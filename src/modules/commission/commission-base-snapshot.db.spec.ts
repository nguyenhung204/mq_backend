import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { randomUUID } from 'crypto';
import { CommissionType } from '../../common/constants/commission.constants';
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
import { recordBaseOrders } from './base-orders';
import { periodKeyForInstant, wallClockSettlement } from './settlement-time';

/**
 * Round 2 (N1, N2, N4): "was order O counted in row R" is a lookup in the stored base of R's period run
 * (commission_base_orders, meta.baseRunId), never an inference from clocks; the sweep only touches rows of runs
 * that counted the order.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('commission refund sweep inclusion snapshot (round 2, real DB)', () => {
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
    ds = await openScratchDb('t_base_snapshot', {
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
    await dropScratchDb(ds, 't_base_snapshot');
  });
  beforeEach(async () => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    await ds.query('TRUNCATE commission_base_orders, commission_ledger, orders, order_status_history, rma_requests, wallets, wallet_transactions CASCADE');
  });

  const cents = (s: string) => BigInt(Math.round(Number(s) * 100));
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

  const run = async (orders: Array<{ id: string; subtotal: string }>) => {
    const id = await recordBaseOrders(ds.manager, 'MONTH', MONTH, orders);
    expect(id).not.toBeNull();
    return id as string;
  };
  const rowWith = (user: string, buyer: string, pv: number, payout: number, baseRunId: string | null, baseAt?: Date) =>
    team(user, buyer, pv, payout, { ...(baseRunId ? { baseRunId } : {}), ...(baseAt ? { baseAt: baseAt.toISOString() } : {}) });

  it('recordBaseOrders stores exactly the given set once per run and nothing for an empty / unreachable manager', async () => {
    const [a, b] = [await mkOrder(randomUUID(), '10.00'), await mkOrder(randomUUID(), '20.50')];
    const r1 = await run([{ id: a, subtotal: '10.00' }, { id: b, subtotal: '20.50' }]);
    const stored = await ds.query('SELECT order_id, subtotal_cents::text AS c FROM commission_base_orders WHERE run_id = $1 ORDER BY c', [r1]);
    expect(stored.map((r: any) => r.c)).toEqual(['1000', '2050']);
    expect(await recordBaseOrders(undefined, 'MONTH', MONTH, [])).toBeNull();
    expect(await recordBaseOrders({ query: async () => { throw new Error('down'); } } as never, 'MONTH', MONTH, [{ id: a, subtotal: '1.00' }])).toBeNull();
  });

  it('recordBaseOrders is all-or-nothing: a failure in chunk 2 leaves no rows of chunk 1, reports the error, returns null', async () => {
    const orders = Array.from({ length: 1500 }, () => ({ id: randomUUID(), subtotal: '1.00' }));
    let calls = 0;
    const flaky = {
      query: (...a: any[]) => (ds.manager as any).query(...a),
      transaction: (fn: any) =>
        ds.transaction((em) =>
          fn({ query: async (...a: any[]) => { if (++calls === 2) throw new Error('chunk 2 failed'); return (em.query as any)(...a); } }),
        ),
    };
    const errors: unknown[] = [];
    expect(await recordBaseOrders(flaky as never, 'MONTH', MONTH, orders, (e) => errors.push(e))).toBeNull();
    expect(errors).toHaveLength(1);
    expect(await ds.query('SELECT 1 FROM commission_base_orders')).toHaveLength(0);
  });

  it('N1: an order that is NOT in the run\'s stored base is never clawed from that row, whatever the clocks say', async () => {
    const buyer = randomUUID();
    const u = randomUUID();
    const o1 = await mkOrder(buyer, '1000.00');
    const o2 = await mkOrder(buyer, '500.00');
    const runId = await run([{ id: o2, subtotal: '500.00' }]); // o1 was already refunded when the base was read
    await rowWith(u, buyer, 500, 25, runId, new Date(Date.now() - HOUR)); // instant taken BEFORE the refund committed
    await markRefunded(o1, new Date());
    await complete(o1, '1000.00');
    await svc.reconcileRefundForOrder(o1);
    await svc.retryPendingReversals();
    expect(await debited(u)).toBe(0n);
  });

  it('N2: an order IN the stored base is clawed even if the refund history stamp (transaction start) is older than the base read', async () => {
    const buyer = randomUUID();
    const u = randomUUID();
    const o1 = await mkOrder(buyer, '1000.00');
    const o2 = await mkOrder(buyer, '500.00');
    const runId = await run([{ id: o1, subtotal: '1000.00' }, { id: o2, subtotal: '500.00' }]);
    await rowWith(u, buyer, 1500, 75, runId, new Date());
    await markRefunded(o1, new Date(Date.now() - 5000)); // stamped (tx start) BEFORE the base was read, committed after
    await complete(o1, '1000.00');
    await svc.reconcileRefundForOrder(o1);
    expect(await debited(u)).toBe(oraclePts(await credited(u), 100000n, 150000n, 100000n, 100000n));
  });

  it('the counted subtotal of the snapshot is the numerator (not the order\'s current subtotal)', async () => {
    const buyer = randomUUID();
    const u = randomUUID();
    const o1 = await mkOrder(buyer, '1000.00');
    const runId = await run([{ id: o1, subtotal: '600.00' }]); // the job counted 600 of it
    await rowWith(u, buyer, 2000, 3000, runId);
    await complete(o1, '1000.00');
    await markRefunded(o1, new Date());
    await svc.reconcileRefundForOrder(o1);
    expect(await debited(u)).toBe(oraclePts(await credited(u), 60000n, 200000n, 100000n, 100000n));
  });

  it('N4: only rows of runs that counted the order open a transaction; a second sweep opens none', async () => {
    const N = 12; // orders in run X, each with N GLOBAL rows of run X
    const orders: string[] = [];
    for (let i = 0; i < N; i++) orders.push(await mkOrder(randomUUID(), '1000.00'));
    const stranger = await mkOrder(randomUUID(), '1000.00'); // counted only by run Y
    const X = await run(orders.map((id) => ({ id, subtotal: '1000.00' })));
    const Y = await run([{ id: stranger, subtotal: '1000.00' }]);
    const recipients: string[] = [];
    for (let i = 0; i < N; i++) {
      const g = randomUUID();
      recipients.push(g);
      await svc.creditIdempotent({
        type: CommissionType.GLOBAL, beneficiaryUserId: g, beneficiaryRank: 6, payoutAmount: 5000, baseAmount: 20000, ratePercent: 2,
        idempotencyKey: `GLOBAL:X:${g}`, periodYearMonth: periodKeyForInstant(ELIGIBLE),
        meta: { gmv: 2000, baseRunId: X },
      });
    }
    const gy = randomUUID();
    await svc.creditIdempotent({
      type: CommissionType.GLOBAL, beneficiaryUserId: gy, beneficiaryRank: 6, payoutAmount: 5000, baseAmount: 20000, ratePercent: 2,
      idempotencyKey: `GLOBAL:Y:${gy}`, periodYearMonth: periodKeyForInstant(ELIGIBLE), meta: { gmv: 2000, baseRunId: Y },
    });
    for (const o of [...orders, stranger]) await complete(o, '100.00');
    const tx = jest.spyOn((svc as any).ledger.manager, 'transaction');
    await svc.retryPendingReversals();
    // the stranger order reaches only Y's single row; X's orders only X's rows: N*N + 1 reversal transactions
    // (+ the attempt-stamp and marker statements are plain queries); no order opened a transaction on a foreign run
    expect(tx.mock.calls.length).toBe(N * N + 1);
    expect(await debited(gy)).toBeGreaterThan(0n);
    // the candidate rows of the stranger are exactly the one row of the run that counted it
    const ctx = await (svc as any).loadRefundContext(stranger);
    expect((await (svc as any).candidateRows(ctx)).map((r: CommissionLedger) => r.beneficiaryUserId)).toEqual([gy]);
    // a re-queue of everything (e.g. a new row of the run) finds all rows already applied: no transaction, no lock
    await ds.query('UPDATE orders SET commission_refund_applied_cents = 0, commission_refund_attempt_at = NULL');
    tx.mockClear();
    await svc.retryPendingReversals();
    expect(tx.mock.calls.length).toBe(0);
  });
});
