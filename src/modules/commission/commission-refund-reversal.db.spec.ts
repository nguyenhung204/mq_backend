import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { randomUUID } from 'crypto';
import {
  CommissionLedgerStatus,
  CommissionType,
} from '../../common/constants/commission.constants';
import { WalletTxReason } from '../../common/constants/wallet.constants';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { Order } from '../orders/entities/order.entity';
import { OrderStatusHistory } from '../orders/entities/order-status-history.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { Wallet } from '../wallet/entities/wallet.entity';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { CommissionLedgerService } from './commission-ledger.service';
import { CommissionBaseOrder } from './entities/commission-base-order.entity';
import { CommissionLedger } from './entities/commission-ledger.entity';

/**
 * C1-1 on real Postgres: proportional reversal of commissions on refunds,
 * idempotency, row locking, fail-closed shortfall, exact points.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('commission refund reversal (C1-1, real DB)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  let svc: CommissionLedgerService;
  let walletLedger: WalletLedgerService;
  const audit = { info: jest.fn(), error: jest.fn() };
  const notify = { toUser: jest.fn(), toPayoutStaff: jest.fn() };
  const prevHold = process.env.COMMISSION_PAYOUT_HOLD;

  beforeAll(async () => {
    ds = await openScratchDb('t_refund_rev', {
      entities: [CommissionBaseOrder, CommissionLedger, Order, OrderStatusHistory, RmaRequest, Wallet, WalletTransaction],
      synchronize: true,
    });
    walletLedger = new WalletLedgerService(
      ds.getRepository(Wallet),
      ds.getRepository(WalletTransaction),
    );
    svc = new CommissionLedgerService(
      ds.getRepository(CommissionLedger),
      walletLedger,
      notify as never,
      audit as never,
      { getLatestRates: async () => ({ rates: { TWD: 1, USD: 0.031 } }) } as never,
      { getPointUsdValue: async () => 0.99999 } as never,
    );
  });
  afterAll(async () => {
    if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
    else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
    await dropScratchDb(ds, 't_refund_rev');
  });
  beforeEach(async () => {
    jest.clearAllMocks();
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    await ds.query('TRUNCATE commission_base_orders, commission_ledger, orders, order_status_history, rma_requests, wallets, wallet_transactions CASCADE');
  });

  const mkOrder = async (total: string, status = 'DELIVERED') => {
    const id = randomUUID();
    await ds.getRepository(Order).insert({
      regionCode: 'TW',
      id,
      code: `O${id.slice(0, 8)}`,
      buyerId: randomUUID(),
      shopId: randomUUID(),
      status,
      subtotal: total,
      shippingFee: '0.00',
      total,
      paymentMethod: 'BANK_TRANSFER',
      shippingAddress: { fullName: 'x', phone: '1', line1: 'a', city: 'c' },
    } as never);
    return id;
  };
  const complete = async (orderId: string, amount: string) => {
    const id = randomUUID();
    await ds.getRepository(RmaRequest).insert({
      id, orderId, buyerId: randomUUID(), shopId: randomUUID(), status: 'COMPLETED',
      reason: 'r', bankInfo: { bankName: 'b', accountNumber: '1', accountName: 'a' }, refundAmount: amount,
    } as never);
    return id;
  };
  const credit = (orderId: string, userId: string, payout: number, type = CommissionType.REFERRAL) =>
    svc.creditIdempotent({
      type,
      beneficiaryUserId: userId,
      beneficiaryRank: 3,
      payoutAmount: payout,
      baseAmount: 10000,
      ratePercent: 10,
      idempotencyKey: `${type}:${orderId}`,
      sourceOrderId: orderId,
    });
  const balance = async (userId: string) =>
    Number((await ds.getRepository(Wallet).findOneOrFail({ where: { userId } })).availableBalance);
  const debitsOf = async (userId: string) =>
    (await ds.getRepository(WalletTransaction).find({ where: { userId } }))
      .filter((t) => (t.meta as any)?.reversal === true)
      .map((t) => Number(t.amount));
  const creditedPts = async (userId: string) =>
    Number(
      (await ds.getRepository(WalletTransaction).find({ where: { userId } })).find(
        (t) => !(t.meta as any)?.reversal,
      )!.amount,
    );
  // the ORIGINAL row (reverse rows are VOID audit rows with the same order and type)
  const rowOf = (orderId: string, type = CommissionType.REFERRAL) =>
    ds
      .getRepository(CommissionLedger)
      .createQueryBuilder('c')
      .where('c.source_order_id = :orderId AND c.type = :type', { orderId, type })
      .andWhere(`c.idempotency_key NOT LIKE 'REVERSE:%'`)
      .getOneOrFail();

  it('full refund: debits exactly the credited points, row VOID + reverse row, replay is a no-op (INV-A)', async () => {
    const o = await mkOrder('1000.00');
    const u = randomUUID();
    await credit(o, u, 1234.56);
    const pts = await creditedPts(u);
    await complete(o, '1000.00');
    const r1 = await svc.reconcileRefundForOrder(o);
    const r2 = await svc.reconcileRefundForOrder(o);
    expect(r1.reversed).toBe(1);
    expect(r2.reversed).toBe(0);
    expect(await debitsOf(u)).toEqual([pts]);
    expect(await balance(u)).toBeCloseTo(0, 2);
    const row = await rowOf(o);
    expect(row.status).toBe(CommissionLedgerStatus.VOID);
    expect(row.payoutAmount).toBe('1234.56');
    const rev = await ds.getRepository(CommissionLedger).find({ where: { idempotencyKey: `REVERSE:REFERRAL:${o}` } });
    expect(rev).toHaveLength(1);
  });

  it('partial then partial then the rest: the total debited equals the credited points exactly (INV-A/B)', async () => {
    const o = await mkOrder('999.00');
    const u = randomUUID();
    await credit(o, u, 777.77);
    const pts = await creditedPts(u);
    await complete(o, '333.33');
    await svc.reconcileRefundForOrder(o);
    const row1 = await rowOf(o);
    expect(row1.status).toBe(CommissionLedgerStatus.CREDITED);
    // reduced TWD: floor(77777 * 33333 / 99900) cents
    const reduced = (77777n * 33333n) / 99900n;
    expect(row1.payoutAmount).toBe(`${(77777n - reduced) / 100n}.${String((77777n - reduced) % 100n).padStart(2, '0')}`);
    await complete(o, '111.11');
    await svc.reconcileRefundForOrder(o);
    await complete(o, '554.56'); // brings the total to 999.00
    await ds.query(`UPDATE orders SET status='REFUNDED' WHERE id=$1`, [o]);
    await svc.reconcileRefundForOrder(o);
    await svc.reconcileRefundForOrder(o);
    const debits = await debitsOf(u);
    expect(debits.length).toBe(3);
    expect(Math.round(debits.reduce((a, b) => a + b, 0) * 100)).toBe(Math.round(pts * 100));
    expect(await balance(u)).toBeCloseTo(0, 2);
    expect((await rowOf(o)).status).toBe(CommissionLedgerStatus.VOID);
  });

  it('many tiny partials never reverse more than credited at any prefix (INV-B)', async () => {
    const o = await mkOrder('1000.00');
    const u = randomUUID();
    await credit(o, u, 100.01);
    const pts = await creditedPts(u);
    let running = 0;
    for (let i = 0; i < 9; i++) {
      await complete(o, '111.11');
      running += 11111;
      await svc.reconcileRefundForOrder(o);
      const sum = (await debitsOf(u)).reduce((a, b) => a + b, 0);
      expect(sum).toBeLessThanOrEqual(pts + 1e-9);
      // floor(pts * running / 100000) in hundredths
      expect(Math.round(sum * 100)).toBe(Math.floor((Math.round(pts * 100) * running) / 100000));
    }
  });

  it('PENDING (held) row: partial reduces the TWD amount, full voids it, no wallet movement', async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'true';
    const o = await mkOrder('1000.00');
    const u = randomUUID();
    await credit(o, u, 500);
    await complete(o, '250.00');
    await svc.reconcileRefundForOrder(o);
    let row = await rowOf(o);
    expect(row.status).toBe(CommissionLedgerStatus.PENDING);
    expect(row.payoutAmount).toBe('375.00');
    await svc.reconcileRefundForOrder(o); // replay
    expect((await rowOf(o)).payoutAmount).toBe('375.00');
    await complete(o, '750.00');
    await ds.query(`UPDATE orders SET status='REFUNDED' WHERE id=$1`, [o]);
    await svc.reconcileRefundForOrder(o);
    row = await rowOf(o);
    expect(row.status).toBe(CommissionLedgerStatus.VOID);
    expect(row.payoutAmount).toBe('500.00');
    expect(await ds.getRepository(Wallet).count()).toBe(0);
  });

  it('a partial reduction while held is what a later flush credits; a second partial then debits in proportion', async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'true';
    const o = await mkOrder('1000.00');
    const u = randomUUID();
    await credit(o, u, 1000);
    await complete(o, '500.00');
    await svc.reconcileRefundForOrder(o); // payout 500.00 while held
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    await svc.flushPendingCredits();
    const flushedPts = await creditedPts(u);
    expect(flushedPts).toBeCloseTo(15.5, 1); // 500 TWD at 0.031
    await complete(o, '250.00'); // total refunded 750 of 1000
    await svc.reconcileRefundForOrder(o);
    // gross 1000, reduced at credit 500, target reduced 750 -> extra 250 of basis 500 = half of the credited points
    const debits = await debitsOf(u);
    expect(debits).toHaveLength(1);
    expect(Math.round(debits[0] * 100)).toBe(Math.floor((Math.round(flushedPts * 100) * 25000) / 50000));
    const row = await rowOf(o);
    expect(row.status).toBe(CommissionLedgerStatus.CREDITED);
    expect(row.payoutAmount).toBe('250.00');
    // the rest
    await complete(o, '250.00');
    await ds.query(`UPDATE orders SET status='REFUNDED' WHERE id=$1`, [o]);
    await svc.reconcileRefundForOrder(o);
    expect((await debitsOf(u)).reduce((a, b) => a + b, 0)).toBeCloseTo(flushedPts, 2);
    expect(await balance(u)).toBeCloseTo(0, 2);
  });

  it('shortfall fails closed (no debit, never negative), then the hourly sweep finishes it once funds are back (INV-D)', async () => {
    const o = await mkOrder('1000.00');
    const u = randomUUID();
    await credit(o, u, 1000);
    const pts = await creditedPts(u);
    // the beneficiary spends most of it
    await walletLedger.debitAvailable({ userId: u, amount: (pts - 1).toFixed(2), reason: WalletTxReason.ADJUST });
    await complete(o, '1000.00');
    await ds.query(`UPDATE orders SET status='REFUNDED' WHERE id=$1`, [o]);
    const r = await svc.reconcileRefundForOrder(o);
    expect(r.parked).toBe(1);
    expect(await balance(u)).toBeCloseTo(1, 2);
    let row = await rowOf(o);
    expect(row.status).toBe(CommissionLedgerStatus.CREDITED);
    expect(row.meta?.reversalPending).toBe(true);
    expect(await debitsOf(u)).toEqual([]);
    // sweep with still no funds: stays parked, no extra audit failure row for the same reason
    const failedBefore = audit.error.mock.calls.length;
    await svc.retryPendingReversals();
    expect(audit.error.mock.calls.length).toBe(failedBefore);
    // top up, the sweep reverses exactly once
    await walletLedger.credit({ userId: u, amount: (pts - 1).toFixed(2), reason: WalletTxReason.ADJUST });
    const sweep = await svc.retryPendingReversals();
    expect(sweep.reversed).toBe(1);
    await svc.retryPendingReversals();
    expect(await debitsOf(u)).toEqual([pts]);
    row = await rowOf(o);
    expect(row.status).toBe(CommissionLedgerStatus.VOID);
    expect(row.meta?.reversalPending).toBeUndefined();
  });

  it('a partially reversed row that is parked on a later shortfall is NOT fully debited by the retry', async () => {
    const o = await mkOrder('1000.00');
    const u = randomUUID();
    await credit(o, u, 1000);
    const pts = await creditedPts(u);
    await complete(o, '300.00');
    await svc.reconcileRefundForOrder(o); // 30% debited
    const first = (await debitsOf(u))[0];
    await walletLedger.debitAvailable({ userId: u, amount: (pts - first - 0.5).toFixed(2), reason: WalletTxReason.ADJUST });
    await complete(o, '400.00'); // 70% total
    await svc.reconcileRefundForOrder(o); // needs ~40% more: shortfall, parked
    expect(await debitsOf(u)).toEqual([first]);
    await svc.retryPendingReversals(); // still short: nothing debited, never the full amount
    expect(await debitsOf(u)).toEqual([first]);
    expect(await balance(u)).toBeGreaterThanOrEqual(0);
    const row = await rowOf(o);
    expect(row.status).toBe(CommissionLedgerStatus.CREDITED);
    expect((row.meta as any).refund.byOrder[o].applied).toBe(30000);
  });

  it('concurrent reconciles of the same order debit once (pessimistic row lock)', async () => {
    const o = await mkOrder('1000.00');
    const u = randomUUID();
    await credit(o, u, 1000);
    const pts = await creditedPts(u);
    await complete(o, '400.00');
    await Promise.all([1, 2, 3, 4].map(() => svc.reconcileRefundForOrder(o)));
    const debits = await debitsOf(u);
    expect(debits).toHaveLength(1);
    expect(Math.round(debits[0] * 100)).toBe(Math.floor((Math.round(pts * 100) * 40000) / 100000));
  });

  it('out-of-order triggers (later RMA first) never over-reverse and end exact', async () => {
    const o = await mkOrder('1000.00');
    const u = randomUUID();
    await credit(o, u, 1000);
    const pts = await creditedPts(u);
    await complete(o, '600.00');
    await svc.reconcileRefundForOrder(o);
    // a stale target (only 100 refunded) arrives late: nothing happens
    const id = (await rowOf(o)).id;
    await ds.transaction((em) => (svc as any).reconcileLocked(em, id, { orderId: o, refundedCents: 10000n, totalCents: 100000n, shareNum: 1n, shareDen: 1n }));
    const sum = (await debitsOf(u)).reduce((a, b) => a + b, 0);
    expect(Math.round(sum * 100)).toBe(Math.floor((Math.round(pts * 100) * 60000) / 100000));
  });

  it('a commission credited AFTER a partial refund is reduced by the reconcile hook', async () => {
    const o = await mkOrder('1000.00');
    const u = randomUUID();
    await complete(o, '400.00');
    await credit(o, u, 1000);
    const pts = await creditedPts(u);
    await svc.reconcileRefundForOrder(o); // what the referral listener does right after the credit
    const sum = (await debitsOf(u)).reduce((a, b) => a + b, 0);
    expect(Math.round(sum * 100)).toBe(Math.floor((Math.round(pts * 100) * 40000) / 100000));
    // and the sweep has nothing left to do for it
    const sweep = await svc.retryPendingReversals();
    expect(sweep.retried).toBe(0);
  });

  it('only rows of the refunded order are touched; REFERRAL rows of another order are untouched', async () => {
    const o1 = await mkOrder('1000.00');
    const o2 = await mkOrder('1000.00');
    const u = randomUUID();
    await credit(o1, u, 1000);
    await credit(o2, u, 1000);
    await complete(o1, '1000.00');
    await ds.query(`UPDATE orders SET status='REFUNDED' WHERE id=$1`, [o1]);
    await svc.reconcileRefundForOrder(o1);
    expect((await rowOf(o2)).status).toBe(CommissionLedgerStatus.CREDITED);
    expect((await rowOf(o1)).status).toBe(CommissionLedgerStatus.VOID);
  });

  it('a REFUNDED order with no completed RMA row (legacy / admin) still reverses 100%', async () => {
    const o = await mkOrder('1000.00', 'REFUNDED');
    const u = randomUUID();
    await credit(o, u, 1000);
    const pts = await creditedPts(u);
    await svc.reconcileRefundForOrder(o);
    expect(await debitsOf(u)).toEqual([pts]);
  });

  it('an order that was never refunded is never touched (no RMA, DELIVERED)', async () => {
    const o = await mkOrder('1000.00');
    const u = randomUUID();
    await credit(o, u, 1000);
    const r = await svc.reconcileRefundForOrder(o);
    expect(r.reversed).toBe(0);
    expect((await rowOf(o)).status).toBe(CommissionLedgerStatus.CREDITED);
    expect(await debitsOf(u)).toEqual([]);
  });
});
