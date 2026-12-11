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
  const credited = async (u: string) =>
    cents((await ds.getRepository(WalletTransaction).find({ where: { userId: u } })).find((t) => !(t.meta as any)?.reversal)!.amount);
  const debited = async (u: string) =>
    (await ds.getRepository(WalletTransaction).find({ where: { userId: u } }))
      .filter((t) => (t.meta as any)?.reversal === true)
      .reduce((a, t) => a + cents(t.amount), 0n);
  // MQ-03: whole units only; a full refund of a row serving just this order takes everything
  const oraclePts = (p: bigint, num: bigint, den: bigint, c: bigint, total: bigint) =>
    num >= den && c >= total ? p : ((p * num * c) / (den * total * 100n)) * 100n;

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
        ds.transaction(iso, (em) =>
          fn({
            // the GLOBAL base read is the first INSERT .. SELECT of the snapshot transaction
            query: async (sql: string, ...a: any[]) => {
              const isRead = /INSERT INTO commission_base_orders/.test(sql) && /QUARTER/.test(sql);
              if (isRead) { const f = beforeRead; beforeRead = null; if (f) await f(); }
              const r = await (em.query as any)(sql, ...a);
              if (isRead) { const g = afterRead; afterRead = null; if (g) await g(); }
              return r;
            },
            getRepository: () => wrapRepo(em.getRepository(Order)),
          }),
        ),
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
      ds.getRepository(CommissionLedger) as never,
      { findOne: async () => null, create: (x: any) => x, save: async (x: any) => Object.assign(batch, x) } as never,
      svc,
      { getRateTable: async () => new Map([[1, { team: 0, referral: 0 }], [3, { team: 0.05, referral: 0 }]]) } as never,
      audit as never,
      notify as never,
      { get: async () => false } as never,
    );
  }
  function quarterly(g: string, ...others: string[]) {
    // the rank snapshot the 00:00 cron froze before the 02:00 run (payGlobalFunds never captures)
    const snaps: any[] = [g, ...others].map((userId) => ({ periodKey: periodKeyForInstant(ELIGIBLE), userId, mlmRank: 6, accountStatus: 'ACTIVE' }));
    const job = new QuarterlyGlobalFundJob(
      ordersRepo() as never,
      { find: async () => [{ id: g, mlmRank: 6, status: 'ACTIVE' }] } as never,
      ds.getRepository(CommissionLedger) as never,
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

  // ---- N6: a period job snapshots + inserts its row between loadRefundContext and candidateRows of a PARTIAL refund ----
  const inject = (fn: () => Promise<unknown>, method = 'loadRefundContext') => {
    const orig = (svc as any)[method].bind(svc);
    let done = false;
    (svc as any)[method] = async (...a: any[]) => {
      const c = await orig(...a);
      if (!done) { done = true; await fn(); }
      return c;
    };
    return () => { (svc as any)[method] = orig; };
  };

  it.each([['loadRefundContext'], ['candidateRows'], ['loadBaseRuns']])(
    'N6 TEAM: the monthly job runs right after %s of a partial refund: the reversal is not lost',
    async (point) => {
      const buyer = randomUUID(); const up = randomUUID();
      const o1 = await mkOrder(buyer, '1000.00');
      await mkOrder(buyer, '500.00');
      await complete(o1, '400.00');
      const restore = inject(() => monthly(buyer, up).runForMonth(MONTH), point);
      await svc.reconcileRefundForOrder(o1);
      restore();
      for (let i = 0; i < 4; i++) await svc.retryPendingReversals();
      expect(await debited(up)).toBe(oraclePts(await credited(up), 100000n, 150000n, 40000n, 100000n));
    },
  );

  it('N6 GLOBAL: the quarterly job runs right after loadRefundContext of a partial refund: the reversal is not lost', async () => {
    const g = randomUUID();
    const o1 = await mkOrder(randomUUID(), '2000.00');
    await mkOrder(randomUUID(), '1000.00');
    await complete(o1, '1000.00');
    const q = quarterly(g);
    const restore = inject(() => q.job.payGlobalFunds(periodKeyForInstant(ELIGIBLE), q.lock));
    await svc.reconcileRefundForOrder(o1);
    restore();
    for (let i = 0; i < 4; i++) await svc.retryPendingReversals();
    expect(await debited(g)).toBe(oraclePts(await credited(g), 200000n, 300000n, 100000n, 200000n));
  });

  it('a job re-run keeps the rows of the first run (same run id, no duplicate rows, no second credit)', async () => {
    const buyer = randomUUID(); const up = randomUUID();
    await mkOrder(buyer, '1000.00');
    await monthly(buyer, up).runForMonth(MONTH);
    const first = await rowOf(up, CommissionType.TEAM);
    await monthly(buyer, up).runForMonth(MONTH);
    const rows = await ds.query(`SELECT id, meta->>'baseRunId' AS run FROM commission_ledger WHERE type = 'TEAM'`);
    expect(rows).toHaveLength(1);
    expect(rows[0].run).toBe((first.meta as any).baseRunId);
    expect(await ds.getRepository(WalletTransaction).count({ where: { userId: up } })).toBe(1);
  });

  it('the snapshot failing stops the payout (nothing paid, audited, batch not completed); the rerun pays once with a stored base', async () => {
    const buyer = randomUUID(); const up = randomUUID(); const g = randomUUID();
    await mkOrder(buyer, '1000.00');
    const m = monthly(buyer, up);
    const batches = (m as any).batches;
    const saved: string[] = [];
    const save = batches.save;
    batches.save = async (x: any) => { saved.push(x.status); return save(x); };
    (m as any).orders.manager = { query: async () => { throw new Error('snapshot table missing'); } };
    await expect(m.runForMonth(MONTH)).rejects.toThrow('snapshot table missing');
    expect(await ds.getRepository(CommissionLedger).count()).toBe(0);
    expect(saved[saved.length - 1]).toBe('FAILED');
    expect(audit.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'commission.base_snapshot.failed', resourceId: MONTH, reason: 'snapshot table missing' }),
    );
    await monthly(buyer, up).runForMonth(MONTH);
    expect((await rowOf(up, CommissionType.TEAM)).meta).toHaveProperty('baseRunId');

    audit.error.mockClear();
    const q = quarterly(g);
    (q.job as any).orders.manager = { transaction: async () => { throw new Error('serialization failure'); } };
    await expect(q.job.payGlobalFunds(periodKeyForInstant(ELIGIBLE), q.lock)).rejects.toThrow('serialization failure');
    expect(await ds.getRepository(CommissionLedger).count({ where: { type: CommissionType.GLOBAL } })).toBe(0);
    expect(audit.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'commission.base_snapshot.failed', resourceId: periodKeyForInstant(ELIGIBLE), meta: { kind: 'QUARTER' } }),
    );
    const again = quarterly(g);
    await again.job.payGlobalFunds(periodKeyForInstant(ELIGIBLE), again.lock);
    expect((await rowOf(g, CommissionType.GLOBAL)).meta).toHaveProperty('baseRunId');
  });

  // customer rule 41: what is left of an interrupted GLOBAL payout is still computed on the sales of the first run
  it('GLOBAL stopped half way, new sales arrive, rerun: everybody gets the same share and the total is the first pool', async () => {
    const [a, b] = [randomUUID(), randomUUID()].sort();
    await mkOrder(randomUUID(), '1000.00'); // pool 2% = 20 -> 10 each
    const key = periodKeyForInstant(ELIGIBLE);
    const real = svc.creditIdempotent.bind(svc);
    let calls = 0;
    jest.spyOn(svc, 'creditIdempotent').mockImplementation(async (i) => {
      calls += 1;
      if (calls === 2) throw new Error('boom');
      return real(i);
    });
    const first = quarterly(a, b);
    await expect(first.job.payGlobalFunds(key, first.lock)).rejects.toThrow('boom');
    jest.restoreAllMocks();
    await mkOrder(randomUUID(), '1000.00'); // would make it 20 each
    const again = quarterly(a, b);
    await again.job.payGlobalFunds(key, again.lock);
    const rows = await ds.query(`SELECT beneficiary_user_id AS u, payout_amount::text AS pay, meta->>'baseRunId' AS run FROM commission_ledger WHERE type = 'GLOBAL' ORDER BY 1`);
    expect(rows.map((r: any) => [r.u, r.pay])).toEqual([[a, '10.00'], [b, '10.00']]);
    expect(new Set(rows.map((r: any) => r.run)).size).toBe(1);
  });

  it('a re-run of a SETTLED quarter takes no snapshot (no unreferenced run)', async () => {
    const g = randomUUID();
    await mkOrder(randomUUID(), '1000.00');
    const q = quarterly(g);
    (q.job as any).globalSettlements = { findOne: async () => ({ id: 'done' }), create: (x: any) => x, save: async (x: any) => x };
    await q.job.payGlobalFunds(periodKeyForInstant(ELIGIBLE), q.lock);
    expect(await ds.query('SELECT 1 FROM commission_base_orders')).toHaveLength(0);
    expect(await ds.getRepository(CommissionLedger).count()).toBe(0);
  });
});
