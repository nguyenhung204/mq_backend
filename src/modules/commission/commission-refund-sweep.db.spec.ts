import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { randomUUID } from 'crypto';
import { CommissionType } from '../../common/constants/commission.constants';
import { WalletTxReason } from '../../common/constants/wallet.constants';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { OrderStatusHistory } from '../orders/entities/order-status-history.entity';
import { Order } from '../orders/entities/order.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { Wallet } from '../wallet/entities/wallet.entity';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { CommissionLedgerService } from './commission-ledger.service';
import { CommissionBaseOrder } from './entities/commission-base-order.entity';
import { CommissionLedger } from './entities/commission-ledger.entity';
import { wallClockSettlement } from './settlement-time';

/**
 * Fix round 1: the hourly sweep is the safety net, so it must work WITHOUT the inline credit hook
 * (F1), must rotate past permanently parked orders (F2), must not lose a row created mid-reconcile
 * (F3) and compares refunds against the period job's base-read instant (F4).
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('commission refund sweep (fix round 1, real DB)', () => {
  jest.setTimeout(240000);
  let ds: DataSource;
  let svc: CommissionLedgerService;
  let walletLedger: WalletLedgerService;
  const audit = { info: jest.fn(), error: jest.fn() };
  const notify = { toUser: jest.fn(), toPayoutStaff: jest.fn() };
  const prevHold = process.env.COMMISSION_PAYOUT_HOLD;
  const ELIGIBLE = new Date(Date.now() - 3 * 86_400_000);
  const wc = wallClockSettlement(ELIGIBLE);
  const MONTH = `${wc.y}-${String(wc.m).padStart(2, '0')}`;
  const HOUR = 3_600_000;

  beforeAll(async () => {
    ds = await openScratchDb('t_refund_sweep', {
      entities: [CommissionBaseOrder, CommissionLedger, Order, OrderStatusHistory, RmaRequest, Wallet, WalletTransaction],
      synchronize: true,
    });
    walletLedger = new WalletLedgerService(ds.getRepository(Wallet), ds.getRepository(WalletTransaction));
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
    await dropScratchDb(ds, 't_refund_sweep');
  });
  beforeEach(async () => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    await ds.query('TRUNCATE commission_base_orders, commission_ledger, orders, order_status_history, rma_requests, wallets, wallet_transactions CASCADE');
  });

  const cents = (s: string) => BigInt(Math.round(Number(s) * 100));
  const money = (c: bigint) => `${c / 100n}.${String(c % 100n).padStart(2, '0')}`;
  async function mkOrder(buyerId: string, subtotal: string, o: { status?: string; eligible?: Date | null; before?: Date | null } = {}) {
    const id = randomUUID();
    await ds.getRepository(Order).insert({
      regionCode: 'TW',
      id, code: `O${id.slice(0, 8)}`, buyerId, shopId: randomUUID(), status: o.status ?? 'DELIVERED',
      subtotal, shippingFee: '0.00', total: subtotal,
      paymentMethod: 'BANK_TRANSFER', shippingAddress: { fullName: 'x', phone: '1', line1: 'a', city: 'c' },
      salesEligibleAt: o.eligible === undefined ? ELIGIBLE : o.eligible,
      salesEligibleBeforeRefundAt: o.before ?? null,
    } as never);
    return id;
  }
  const complete = (orderId: string, amount: string) =>
    ds.getRepository(RmaRequest).insert({
      id: randomUUID(), orderId, buyerId: randomUUID(), shopId: randomUUID(), status: 'COMPLETED', reason: 'r',
      bankInfo: { bankName: 'b', accountNumber: '1', accountName: 'a' }, refundAmount: amount,
    } as never);
  const markRefunded = async (orderId: string, at: Date) => {
    await ds.query(`UPDATE orders SET status='REFUNDED', sales_eligible_before_refund_at = sales_eligible_at, sales_eligible_at = NULL WHERE id=$1`, [orderId]);
    await ds.getRepository(OrderStatusHistory).insert({ orderId, fromStatus: 'DELIVERED', toStatus: 'REFUNDED', createdAt: at } as never);
  };
  const referral = (user: string, orderId: string, payout = 1000) =>
    svc.creditIdempotent({
      type: CommissionType.REFERRAL, beneficiaryUserId: user, beneficiaryRank: 3, payoutAmount: payout, baseAmount: 10000,
      ratePercent: 10, idempotencyKey: `REFERRAL:${orderId}`, sourceOrderId: orderId,
    });
  const team = (user: string, buyer: string, pv: number, payout: number, meta: Record<string, unknown> = {}) =>
    svc.creditIdempotent({
      type: CommissionType.TEAM, beneficiaryUserId: user, beneficiaryRank: 3, payoutAmount: payout, baseAmount: pv,
      ratePercent: 5, idempotencyKey: `TEAM:${MONTH}:${user}:leaf:${buyer}`, branchRootUserId: buyer, periodYearMonth: MONTH,
      meta: { leafUserId: buyer, ...meta },
    });
  const credited = async (u: string) =>
    cents((await ds.getRepository(WalletTransaction).find({ where: { userId: u } })).find((t) => !(t.meta as any)?.reversal)!.amount);
  const debited = async (u: string) =>
    (await ds.getRepository(WalletTransaction).find({ where: { userId: u } }))
      .filter((t) => (t.meta as any)?.reversal === true)
      .reduce((a, t) => a + cents(t.amount), 0n);
  // MQ-03: whole units only; a full refund of a row serving just this order takes everything
  const oraclePts = (p: bigint, num: bigint, den: bigint, c: bigint, total: bigint) =>
    num >= den && c >= total ? p : ((p * num * c) / (den * total * 100n)) * 100n;

  it.each([['hook never ran'], ['hook parked on an empty wallet, topped up later']])(
    'F1: a REFERRAL credited after a partial refund is reversed by the SWEEP alone (%s)',
    async (variant) => {
      const buyer = randomUUID();
      const u = randomUUID();
      const o = await mkOrder(buyer, '1000.00', { eligible: null });
      await complete(o, '400.00');
      expect(await svc.reconcileRefundForOrder(o)).toMatchObject({ rows: 0 }); // refund time: nothing to reverse, marker advances
      await ds.query('UPDATE orders SET sales_eligible_at = $2 WHERE id = $1', [o, ELIGIBLE]);
      await referral(u, o); // credited WITHOUT calling the listener hook
      const p = await credited(u);
      if (variant !== 'hook never ran') {
        await walletLedger.debitAvailable({ userId: u, amount: money(p), reason: WalletTxReason.ADJUST });
        expect((await svc.reconcileRefundForOrder(o)).parked).toBe(1); // what the hook would have done
        await walletLedger.credit({ userId: u, amount: money(p), reason: WalletTxReason.ADJUST });
      }
      await svc.retryPendingReversals();
      await svc.retryPendingReversals();
      expect(await debited(u)).toBe(oraclePts(p, 1n, 1n, 40000n, 100000n));
    },
  );

  it('F2: 200 permanently parked orders do not starve order #201 (lost event): the sweep rotates', async () => {
    const parked: string[] = [];
    for (let i = 0; i < 200; i++) {
      const u = randomUUID();
      const o = await mkOrder(randomUUID(), '1000.00');
      await referral(u, o, 100);
      await walletLedger.debitAvailable({ userId: u, amount: money(await credited(u)), reason: WalletTxReason.ADJUST });
      await complete(o, '1000.00');
      await markRefunded(o, new Date(Date.now() + HOUR));
      parked.push(o);
    }
    const lostUser = randomUUID();
    const lost = await mkOrder(randomUUID(), '1000.00');
    await referral(lostUser, lost, 100);
    await complete(lost, '1000.00');
    await markRefunded(lost, new Date(Date.now() + HOUR)); // its event was lost: nobody reconciled it
    const p = await credited(lostUser);
    // everything starts un-attempted; run the sweep until #201 has certainly had its turn
    for (let i = 0; i < 3; i++) await svc.retryPendingReversals();
    expect(await debited(lostUser)).toBe(p);
    // the parked ones were attempted and stay parked (fail closed), not hot-looping at the head
    const attempted = await ds.query(`SELECT count(*)::int AS n FROM orders WHERE commission_refund_attempt_at IS NOT NULL`);
    expect(attempted[0].n).toBe(201);
  });

  it('F2b: an order that stays parked goes to the back after each try (least recently tried first)', async () => {
    const [u1, u2] = [randomUUID(), randomUUID()];
    const [o1, o2] = [await mkOrder(randomUUID(), '1000.00'), await mkOrder(randomUUID(), '1000.00')];
    for (const [u, o] of [[u1, o1], [u2, o2]] as const) {
      await referral(u, o, 100);
      await walletLedger.debitAvailable({ userId: u, amount: money(await credited(u)), reason: WalletTxReason.ADJUST });
      await complete(o, '1000.00');
      await markRefunded(o, new Date(Date.now() + HOUR));
    }
    await svc.retryPendingReversals(1);
    await svc.retryPendingReversals(1);
    const t = await ds.query(`SELECT id, commission_refund_attempt_at AS at FROM orders ORDER BY id`);
    expect(t.every((r: any) => r.at !== null)).toBe(true); // limit 1 twice reached both orders
  });

  it('F2c: a re-queue that lands DURING the attempt is not overwritten by a post-attempt stamp (stamp is before)', async () => {
    const u = randomUUID();
    const o = await mkOrder(randomUUID(), '1000.00');
    await referral(u, o, 100);
    await complete(o, '500.00'); // no reconcile yet: the sweep picks it up
    const orig = svc.reconcileRefundForOrder.bind(svc);
    jest.spyOn(svc, 'reconcileRefundForOrder').mockImplementation(async (id, rma, opts) => {
      const r = await orig(id, rma, opts);
      // a new commission row for this order is created mid-attempt: its re-queue clears the attempt stamp
      await ds.query('UPDATE orders SET commission_refund_applied_cents = 0, commission_refund_attempt_at = NULL WHERE id = $1', [id]);
      return r;
    });
    await svc.retryPendingReversals();
    jest.restoreAllMocks();
    const row = (await ds.query('SELECT commission_refund_attempt_at AS at FROM orders WHERE id = $1', [o]))[0];
    expect(row.at).toBeNull(); // still first in line for the next sweep
  });

  it('N5: creditIdempotent returning an EXISTING row re-queues the order (crash between row commit and re-queue, job re-run)', async () => {
    const u = randomUUID();
    const o = await mkOrder(randomUUID(), '1000.00', { eligible: null });
    await complete(o, '400.00');
    await svc.reconcileRefundForOrder(o); // marker advances: no row yet
    await ds.query('UPDATE orders SET sales_eligible_at = $2 WHERE id = $1', [o, ELIGIBLE]);
    await referral(u, o);
    // simulate the crash: the row is committed but its re-queue never happened
    await ds.query('UPDATE orders SET commission_refund_applied_cents = 40000, commission_refund_attempt_at = now() WHERE id = $1', [o]);
    await referral(u, o); // the job runs again, finds the row
    const row = (await ds.query('SELECT commission_refund_applied_cents AS c, commission_refund_attempt_at AS at FROM orders WHERE id=$1', [o]))[0];
    expect(row.c).toBe('0');
    expect(row.at).toBeNull();
    await svc.retryPendingReversals();
    expect(await debited(u)).toBe(oraclePts(await credited(u), 1n, 1n, 40000n, 100000n));
  });

  it('N9/K20: a REFERRAL credited between the candidate read and the marker write of a partial refund (no hook) is still reduced', async () => {
    const u = randomUUID();
    const o = await mkOrder(randomUUID(), '1000.00');
    await complete(o, '400.00');
    const orig = (svc as any).candidateRows.bind(svc);
    let injected = false;
    jest.spyOn(svc as any, 'candidateRows').mockImplementation(async (ctx: unknown) => {
      const rows = await orig(ctx);
      if (!injected) {
        injected = true;
        await referral(u, o); // credited right now, after the candidate read (its inline re-queue is swallowed by the marker write)
      }
      return rows;
    });
    await svc.reconcileRefundForOrder(o);
    jest.restoreAllMocks();
    for (let i = 0; i < 3; i++) await svc.retryPendingReversals();
    expect(await debited(u)).toBe(oraclePts(await credited(u), 1n, 1n, 40000n, 100000n));
  });

  it('F3: a TEAM row created between the candidate read and the marker write is not lost', async () => {
    const buyer = randomUUID();
    const [u0, u] = [randomUUID(), randomUUID()];
    const o = await mkOrder(buyer, '1000.00');
    await team(u0, buyer, 2000, 80); // one row exists, so reconcile has something to read
    await complete(o, '500.00');
    const orig = (svc as any).candidateRows.bind(svc);
    let first = true;
    jest.spyOn(svc as any, 'candidateRows').mockImplementation(async (ctx: unknown) => {
      const rows = await orig(ctx);
      if (first) {
        first = false;
        await team(u, buyer, 2000, 80); // the period job inserts its next row right now
      }
      return rows;
    });
    await svc.reconcileRefundForOrder(o);
    jest.restoreAllMocks();
    expect(await debited(u)).toBe(0n); // not reached by this pass ...
    await svc.retryPendingReversals(); // ... but re-queued, so the sweep reduces it
    expect(await debited(u)).toBe(oraclePts(await credited(u), 100000n, 200000n, 50000n, 100000n));
  });

  it('F4: the base-read instant (meta.baseAt), not the row insert time, decides whether a row counted the order', async () => {
    const buyer = randomUUID();
    const [uIn, uOut] = [randomUUID(), randomUUID()];
    const o = await mkOrder(buyer, '1000.00');
    // fully refunded 30 minutes ago; both rows are inserted NOW (after the refund)
    await markRefunded(o, new Date(Date.now() - 30 * 60_000));
    await complete(o, '1000.00');
    await team(uIn, buyer, 3000, 90, { baseAt: new Date(Date.now() - HOUR).toISOString() }); // base read BEFORE the refund: counted the order
    await team(uOut, buyer, 3000, 90, { baseAt: new Date(Date.now() - 10 * 60_000).toISOString() }); // read AFTER the refund: excluded it
    await svc.reconcileRefundForOrder(o);
    expect(await debited(uIn)).toBe(oraclePts(await credited(uIn), 100000n, 300000n, 100000n, 100000n));
    expect(await debited(uOut)).toBe(0n);
  });
});
