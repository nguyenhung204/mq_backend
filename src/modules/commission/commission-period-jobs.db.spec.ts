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
import { MonthlyCommissionJob } from './monthly-commission.job';
import { QuarterlyGlobalFundJob } from './quarterly-global-fund.job';
import { periodKeyForInstant, wallClockSettlement } from './settlement-time';

/**
 * Round 2: the REAL monthly TEAM job and quarterly GLOBAL job store the inclusion snapshot of their base read and
 * tie their rows to it, so a refund racing the base read is decided by membership, not by clocks.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('commission refund sweep real period jobs vs refunds (round 2, real DB)', () => {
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
    ds = await openScratchDb('t_period_jobs', {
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
    await dropScratchDb(ds, 't_period_jobs');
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
  const oraclePts = (p: bigint, num: bigint, den: bigint, c: bigint, total: bigint) => (p * num * c) / (den * total);

  let beforeRead: null | (() => Promise<void>) = null;
  let afterRead: null | (() => Promise<void>) = null;
  const wrapRepo = (repo: any) => ({
    createQueryBuilder: (a: string) => {
      const qb: any = repo.createQueryBuilder(a);
      for (const m of ['getMany', 'getRawOne']) {
        const o = qb[m].bind(qb);
        qb[m] = async (...x: any[]) => {
          const f = beforeRead; beforeRead = null; if (f) await f();
          const r = await o(...x);
          const g = afterRead; afterRead = null; if (g) await g();
          return r;
        };
      }
      return qb;
    },
  });
  const ordersRepo = () => ({
    ...wrapRepo(ds.getRepository(Order)),
    manager: {
      query: (...a: any[]) => (ds as any).query(...a),
      transaction: (iso: any, fn: any) =>
        ds.transaction(iso, (em) => fn({ query: em.query.bind(em), getRepository: () => wrapRepo(em.getRepository(Order)) })),
    },
  });
  function monthly(buyer: string, up: string) {
    const users = [
      { id: buyer, mlmRank: 1, referrerId: up, status: 'ACTIVE' },
      { id: up, mlmRank: 3, referrerId: null, status: 'ACTIVE' },
    ];
    const snaps: any[] = [];
    const batch: any = {};
    return new MonthlyCommissionJob(
      ordersRepo() as never,
      { find: async () => users } as never,
      { find: async () => [] } as never,
      { find: async () => snaps, save: async (x: any) => { snaps.push(x); return x; }, create: (x: any) => x } as never,
      {} as never,
      { findOne: async () => null, create: (x: any) => x, save: async (x: any) => Object.assign(batch, x) } as never,
      svc,
      { getRateTable: async () => new Map([[1, { team: 0, referral: 0 }], [3, { team: 0.05, referral: 0 }]]) } as never,
      audit as never,
      notify as never,
    );
  }
  function quarterly(g: string) {
    const snaps: any[] = [];
    const job = new QuarterlyGlobalFundJob(
      ordersRepo() as never,
      { find: async () => [{ id: g, mlmRank: 6, status: 'ACTIVE' }] } as never,
      {} as never,
      { findOne: async () => null, create: (x: any) => x, save: async (x: any) => x } as never,
      { findOne: async () => null, find: async () => [], save: async (x: any) => x, create: (x: any) => x } as never,
      { find: async () => snaps, save: async (r: any) => { snaps.push(...r); return r; }, create: (x: any) => x } as never,
      {} as never,
      svc,
      { getGlobalFundTiers: async () => [6] } as never,
      { getGlobalFundPercent: async () => 0.02 } as never,
      {} as never, audit as never, notify as never,
    );
    return { job, lock: { periodKey: periodKeyForInstant(ELIGIBLE), asOf: new Date(), rates: {} } as never };
  }
  const refund = async (o: string, stampAgoMs = 0) => {
    await complete(o, (await ds.query('SELECT total FROM orders WHERE id=$1', [o]))[0].total);
    await markRefunded(o, new Date(Date.now() - stampAgoMs));
  };
  const rowOf = (user: string, type: CommissionType) =>
    ds.getRepository(CommissionLedger).createQueryBuilder('c').where('c.beneficiary_user_id = :user AND c.type = :type', { user, type }).andWhere(`c.idempotency_key NOT LIKE 'REVERSE:%'`).getOneOrFail();

  it('TEAM: the real job stores the base snapshot and every row carries its run id', async () => {
    const buyer = randomUUID(); const up = randomUUID();
    const o1 = await mkOrder(buyer, '1000.00');
    await mkOrder(buyer, '500.00');
    await monthly(buyer, up).runForMonth(MONTH);
    const row = await rowOf(up, CommissionType.TEAM);
    const runId = (row.meta as any).baseRunId as string;
    expect(runId).toEqual(expect.any(String));
    const stored = await ds.query('SELECT order_id FROM commission_base_orders WHERE run_id = $1', [runId]);
    expect(stored.map((r: any) => r.order_id)).toContain(o1);
    expect(stored).toHaveLength(2);
  });

  it('N1 TEAM: a full refund committed after the job took its instant but BEFORE the base read is not clawed (o1 not in the base)', async () => {
    const buyer = randomUUID(); const up = randomUUID();
    const o1 = await mkOrder(buyer, '1000.00');
    await mkOrder(buyer, '500.00');
    beforeRead = () => refund(o1);
    await monthly(buyer, up).runForMonth(MONTH);
    await svc.retryPendingReversals();
    expect(await debited(up)).toBe(0n);
    expect((await rowOf(up, CommissionType.TEAM)).baseAmount).toBe('500.00');
  });

  it('N2 TEAM: a refund whose history stamp (transaction start) predates the base read but commits after it IS clawed 1000/1500', async () => {
    const buyer = randomUUID(); const up = randomUUID();
    const o1 = await mkOrder(buyer, '1000.00');
    await mkOrder(buyer, '500.00');
    afterRead = () => refund(o1, 5000);
    await monthly(buyer, up).runForMonth(MONTH);
    await svc.retryPendingReversals();
    expect(await debited(up)).toBe(oraclePts(await credited(up), 100000n, 150000n, 100000n, 100000n));
  });

  it('N1 GLOBAL: refund before the GMV read is not clawed; N2 GLOBAL: straddling refund is clawed 2000/3000', async () => {
    const buyer = randomUUID(); const g1 = randomUUID(); const g2 = randomUUID();
    const o1 = await mkOrder(buyer, '2000.00');
    await mkOrder(randomUUID(), '1000.00');
    const a = quarterly(g1);
    beforeRead = () => refund(o1);
    await a.job.payGlobalFunds(periodKeyForInstant(ELIGIBLE), a.lock);
    await svc.retryPendingReversals();
    expect(await debited(g1)).toBe(0n);
    // second scenario on fresh data
    await ds.query('TRUNCATE commission_base_orders, commission_ledger, orders, order_status_history, rma_requests, wallets, wallet_transactions CASCADE');
    const o2 = await mkOrder(buyer, '2000.00');
    await mkOrder(randomUUID(), '1000.00');
    const b = quarterly(g2);
    afterRead = () => refund(o2, 5000);
    await b.job.payGlobalFunds(periodKeyForInstant(ELIGIBLE), b.lock);
    await svc.retryPendingReversals();
    expect(await debited(g2)).toBe(oraclePts(await credited(g2), 200000n, 300000n, 200000n, 200000n));
  });
});
