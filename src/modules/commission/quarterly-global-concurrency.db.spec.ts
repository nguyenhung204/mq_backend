import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { UserRole } from '../../common/constants/user-role';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { MlmClosure } from '../mlm/entities/mlm-closure.entity';
import { MlmClosureService } from '../mlm/mlm-closure.service';
import { OrderStatusHistory } from '../orders/entities/order-status-history.entity';
import { Order } from '../orders/entities/order.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { Region } from '../regions/entities/region.entity';
import { User } from '../users/entities/user.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { Wallet } from '../wallet/entities/wallet.entity';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { CommissionLedgerService } from './commission-ledger.service';
import { CommissionBaseOrder } from './entities/commission-base-order.entity';
import { CommissionLedger } from './entities/commission-ledger.entity';
import { QuarterlyFxLock } from './entities/quarterly-fx-lock.entity';
import { QuarterlyRankSnapshot } from './entities/quarterly-rank-snapshot.entity';
import { GlobalFundSettlement, SettlementBatch } from './entities/settlement-batch.entity';
import { BatchAlreadyRunningException } from '../../common/errors/domain.exceptions';
import { QUARTERLY_GLOBAL_POLICY_KEY, QuarterlyGlobalFundJob } from './quarterly-global-fund.job';

/**
 * Spec 5 and 12: GLOBAL of a closed quarter pays on the ranks frozen at the cutoff. Concurrent runs, the durable
 * "captured late" marker, and the refusal edge cases (notify failure, empty system, no volume). Real DB.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('GLOBAL quarter settlement: concurrency, late-snapshot marker and refusal edge cases', () => {
  jest.setTimeout(120000);
  const Q = '2026Q3';
  const TIERS = [5, 6, 7, 8, 9, 10];
  let ds: DataSource;
  let walletLedger: WalletLedgerService;
  let closure: MlmClosureService;
  let job: QuarterlyGlobalFundJob;
  const prevHold = process.env.COMMISSION_PAYOUT_HOLD;
  const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const notify = { toUser: jest.fn(), toPayoutStaff: jest.fn() };
  let fxFail = false;
  const fxStub = {
    getLatestRates: async () => ({ rates: { TWD: 1, USD: 1 }, asOf: '2026-11-22T00:00:00.000Z' }),
    resolveRatesAsOf: async (asOf: Date) => { if (fxFail) throw new Error('fx boom'); return ({
      rates: { TWD: 1, USD: 1, MYR: 0.14, SGD: 0.042, VND: 780 },
      source: 'stub',
      asOf: asOf.toISOString(),
    }); },
  };
  const financeStub = { getPointUsdValue: async () => 1, getGlobalFundPercent: async () => 0.02 };
  const rankConfigStub = { getRateTable: async () => new Map(), getGlobalFundTiers: async () => TIERS };
  const actor = { id: randomUUID(), email: 'acc@mq.test' };

  let member: string;
  const count = async (table: string) => Number((await ds.query(`SELECT COUNT(*) AS n FROM ${table}`))[0].n);
  const noSideEffects = async () => {
    expect(await count('settlement_batches')).toBe(0);
    expect(await count('global_fund_settlements')).toBe(0);
    expect(await count('commission_ledger')).toBe(0);
    expect(await count('wallet_transactions')).toBe(0);
    expect(await count('commission_base_orders')).toBe(0);
  };

  beforeAll(async () => {
    ds = await openScratchDb('t_global_concurrency', {
      entities: [
        User, MlmClosure, Order, OrderStatusHistory, RmaRequest, Wallet, WalletTransaction, CommissionLedger,
        CommissionBaseOrder, SettlementBatch, GlobalFundSettlement, QuarterlyRankSnapshot, QuarterlyFxLock, Region,
      ],
      synchronize: true,
    });
    closure = new MlmClosureService(ds.getRepository(MlmClosure));
    walletLedger = new WalletLedgerService(ds.getRepository(Wallet), ds.getRepository(WalletTransaction));
    const commissions = new CommissionLedgerService(
      ds.getRepository(CommissionLedger), walletLedger, notify as never, audit as never,
      fxStub as never, financeStub as never,
    );
    job = new QuarterlyGlobalFundJob(
      ds.getRepository(Order), ds.getRepository(User), ds.getRepository(CommissionLedger),
      ds.getRepository(SettlementBatch), ds.getRepository(GlobalFundSettlement),
      ds.getRepository(QuarterlyRankSnapshot), ds.getRepository(QuarterlyFxLock),
      commissions, rankConfigStub as never, financeStub as never, fxStub as never, audit as never, notify as never,
    );
  });
  afterAll(async () => {
    if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
    else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
    await dropScratchDb(ds, 't_global_concurrency');
  });
  beforeEach(async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    // shared mocks are reset every test (jest --randomize)
    for (const m of [audit.info, audit.warn, audit.error, notify.toUser, notify.toPayoutStaff]) m.mockReset();
    const tables = ds.entityMetadatas.map((m) => `"${m.tableName}"`).join(', ');
    await ds.query(`TRUNCATE ${tables} RESTART IDENTITY CASCADE`);
    await ds.query(`INSERT INTO regions (code, name, iana_tz) VALUES ('TW','Taiwan','Asia/Taipei')`);
    // one R10 member (qualifies for all 6 tiers) and a 1000.00 delivered order in Q3: pool 20.00 per tier
    member = randomUUID();
    await ds.getRepository(User).insert({
      id: member, email: `${member}@mq.test`, passwordHash: 'h', fullName: 'm', roles: [UserRole.BUYER],
      status: 'ACTIVE', mlmRank: 10, referrerId: null, regionCode: 'TW',
    } as never);
    await walletLedger.ensureWallet(member);
    await closure.syncOnRegister(member, null);
    await ds.getRepository(Order).insert({
      id: randomUUID(), code: 'T0000000001', regionCode: 'TW', buyerId: member, shopId: randomUUID(), status: 'DELIVERED',
      paymentMethod: 'BANK_TRANSFER', subtotal: '1000.00', shippingFee: '0.00', total: '1000.00', currency: 'TWD',
      salesEligibleAt: new Date('2026-08-10T02:00:00.000Z'),
      shippingAddress: { fullName: 'x', phone: '1', line1: 'a', city: 'c' },
    } as never);
  });


  const sumLedger = async () => Number((await ds.query(`SELECT COALESCE(SUM(payout_amount),0) AS s FROM commission_ledger`))[0].s);
  const walletSum = async () => Number((await ds.query(`SELECT COALESCE(SUM(amount),0) AS s FROM wallet_transactions`))[0].s);
  const lateOf = async () =>
    (await ds.getRepository(SettlementBatch).findOne({ where: { periodYearMonth: Q } }))?.meta?.rankSnapshotCapturedLate;
  beforeEach(() => { fxFail = false; });

  it('R1 three concurrent runs, no snapshot, no flag: all refused, nothing written', async () => {
    const rs = await Promise.allSettled([job.runForQuarter(Q), job.runForQuarter(Q), job.runForQuarter(Q)]);
    expect(rs.every((r) => r.status === 'rejected')).toBe(true);
    await noSideEffects();
    expect(await count('quarterly_rank_snapshots')).toBe(0);
  });

  it('R2 concurrent ensureRankSnapshot (cron and admin): the loser reads back the existing snapshot, no raw unique error', async () => {
    const rs = await Promise.allSettled([job.ensureRankSnapshot(Q), job.ensureRankSnapshot(Q), job.ensureRankSnapshot(Q)]);
    expect(rs.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
    for (const r of rs) expect((r as PromiseFulfilledResult<unknown[]>).value).toHaveLength(1);
    expect(await count('quarterly_rank_snapshots')).toBe(1);
  });

  it('R2b concurrent runs WITH the flag: never a double payment, no orphan RUNNING batch', async () => {
    await Promise.allSettled([
      job.runForQuarter(Q, { acceptCurrentRanks: true, actor }),
      job.runForQuarter(Q, { acceptCurrentRanks: true, actor }),
      job.runForQuarter(Q, { acceptCurrentRanks: true, actor }),
    ]);
    expect(await ds.query(`SELECT 1 FROM settlement_batches WHERE status='RUNNING'`)).toHaveLength(0);
    expect(await count('commission_ledger')).toBe(6);
    expect(await sumLedger()).toBe(120);
  });

  it('R3 concurrent runs with a snapshot present: pays once (6 rows, 120.00)', async () => {
    await job.ensureRankSnapshot(Q);
    await Promise.allSettled([job.runForQuarter(Q), job.runForQuarter(Q), job.runForQuarter(Q), job.runForQuarter(Q)]);
    expect(await ds.query(`SELECT 1 FROM settlement_batches WHERE status='RUNNING'`)).toHaveLength(0);
    expect(await count('commission_ledger')).toBe(6);
    expect(await sumLedger()).toBe(120);
  });

  it('R4 cron capture racing an admin flag run: one snapshot set, no orphan RUNNING, paid at most once', async () => {
    const rs = await Promise.allSettled([job.ensureRankSnapshot(Q), job.runForQuarter(Q, { acceptCurrentRanks: true, actor }), job.ensureRankSnapshot(Q)]);
    // the single flagged run always pays: whoever captured first, the run uses that snapshot
    expect(rs.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
    expect(await count('quarterly_rank_snapshots')).toBe(1);
    expect(await ds.query(`SELECT 1 FROM settlement_batches WHERE status='RUNNING'`)).toHaveLength(0);
    expect(await count('commission_ledger')).toBe(6);
    expect(await sumLedger()).toBe(120);
  });

  it('R5 failure after the late capture (fx down): FAILED batch keeps the mark; a rerun without the flag completes and keeps it', async () => {
    fxFail = true;
    await expect(job.runForQuarter(Q, { acceptCurrentRanks: true, actor })).rejects.toBeDefined();
    expect(await lateOf()).toMatchObject({ by: actor.email });
    expect(await count('quarterly_rank_snapshots')).toBe(1);
    fxFail = false;
    expect((await job.runForQuarter(Q)).status).toBe('COMPLETED');
    expect(await lateOf()).toMatchObject({ by: actor.email });
    expect(await sumLedger()).toBe(120);
  });

  it('R6 the late mark is durable BEFORE the capture: a crash right after the capture still leaves the mark', async () => {
    const real = job.ensureRankSnapshot.bind(job);
    let markAtCapture: unknown;
    jest.spyOn(job, 'ensureRankSnapshot').mockImplementationOnce(async (key: string) => {
      markAtCapture = await lateOf();
      await real(key);
      throw new Error('process died right after the capture');
    });
    await expect(job.runForQuarter(Q, { acceptCurrentRanks: true, actor })).rejects.toThrow('process died');
    expect(markAtCapture).toMatchObject({ by: actor.email });
    expect(await count('quarterly_rank_snapshots')).toBe(1);
    expect(await lateOf()).toMatchObject({ by: actor.email });
    // the rerun does not drop the mark and does not pay silently on an unmarked snapshot
    expect((await job.runForQuarter(Q)).status).toBe('COMPLETED');
    expect(await lateOf()).toMatchObject({ by: actor.email });
  });

  it('R6b a capture that fails leaves a marked FAILED batch and the next run without the flag is still refused', async () => {
    jest.spyOn(job, 'ensureRankSnapshot').mockRejectedValueOnce(new Error('db hiccup'));
    await expect(job.runForQuarter(Q, { acceptCurrentRanks: true, actor })).rejects.toThrow('db hiccup');
    expect(await count('quarterly_rank_snapshots')).toBe(0);
    expect(await lateOf()).toMatchObject({ by: actor.email });
    await expect(job.runForQuarter(Q)).rejects.toMatchObject({ code: 'GLOBAL_RANK_SNAPSHOT_MISSING' });
    expect(await count('commission_ledger')).toBe(0);
    expect(notify.toPayoutStaff.mock.lastCall?.[3]).toEqual({ periodKey: Q, kind: 'SNAPSHOT_MISSING' });
  });

  it('R6c a late capture alerts the payout staff proactively', async () => {
    await job.runForQuarter(Q, { acceptCurrentRanks: true, actor });
    expect(notify.toPayoutStaff).toHaveBeenCalledTimes(1);
    expect(String(notify.toPayoutStaff.mock.calls[0][0]).toLowerCase()).toContain('late');
    // the web picks its text from the meta
    expect(notify.toPayoutStaff.mock.calls[0][3]).toEqual({ periodKey: Q, kind: 'CAPTURED_LATE' });
  });

  it('R6d a failing alert never blocks the late-capture payout', async () => {
    notify.toPayoutStaff.mockRejectedValueOnce(new Error('notify down'));
    expect((await job.runForQuarter(Q, { acceptCurrentRanks: true, actor })).status).toBe('COMPLETED');
  });

  it('R7 flag but zero users: nothing is captured, so no mark / no warn / no batch, and the error keeps its code', async () => {
    await ds.query(`TRUNCATE users CASCADE`);
    await expect(job.runForQuarter(Q, { acceptCurrentRanks: true, actor })).rejects.toMatchObject({
      code: 'GLOBAL_RANK_SNAPSHOT_MISSING',
    });
    expect(audit.warn).not.toHaveBeenCalled();
    expect(await count('settlement_batches')).toBe(0);
    expect(await count('quarterly_rank_snapshots')).toBe(0);
  });

  it('R8 a failing alert in the refusal branch does not mask GLOBAL_RANK_SNAPSHOT_MISSING', async () => {
    notify.toPayoutStaff.mockRejectedValueOnce(new Error('notify down'));
    await expect(job.runForQuarter(Q)).rejects.toMatchObject({ code: 'GLOBAL_RANK_SNAPSHOT_MISSING' });
    await noSideEffects();
  });

  it('R10 no snapshot and no volume: SKIPPED_NO_VOLUME as before, nothing captured, nothing refused or marked', async () => {
    await ds.query(`DELETE FROM orders`);
    const r = await job.runForQuarter(Q);
    expect(r.status).toBe('SKIPPED_NO_VOLUME');
    expect(await count('quarterly_rank_snapshots')).toBe(0);
    expect(await count('commission_ledger')).toBe(0);
    expect(await count('wallet_transactions')).toBe(0);
    expect(audit.error).not.toHaveBeenCalled();
    expect(notify.toPayoutStaff).not.toHaveBeenCalled();
    // with the flag it is the same: nothing to capture for, so no late mark
    await ds.query(`DELETE FROM settlement_batches`);
    expect((await job.runForQuarter(Q, { acceptCurrentRanks: true, actor })).status).toBe('SKIPPED_NO_VOLUME');
    expect(await count('quarterly_rank_snapshots')).toBe(0);
    expect(audit.warn).not.toHaveBeenCalled();
  });

  // the overview window is relative to "now": pin only the Date so the quarter never drops out of the window
  const overviewAt = async () => {
    jest.useFakeTimers({
      now: new Date('2026-11-23T00:00:00.000Z'),
      doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'performance', 'hrtime'],
    });
    try {
      return await job.listQuarterlyOverview(8);
    } finally {
      jest.useRealTimers();
    }
  };

  it('R11 the PENDING preview splits the pool like the payout (everyone the same whole share, MQ-03)', async () => {
    for (let i = 0; i < 2; i++) {
      const id = randomUUID();
      await ds.getRepository(User).insert({
        id, email: `${id}@mq.test`, passwordHash: 'h', fullName: 'x', roles: [UserRole.BUYER],
        status: 'ACTIVE', mlmRank: 10, referrerId: null, regionCode: 'TW',
      } as never);
    }
    const rows = await overviewAt();
    const q = rows.find((x) => x.periodKey === Q)!;
    expect(q).toBeDefined();
    for (const tier of q.globalFund.tiers) {
      expect(tier.status).toBe('PENDING');
      const amounts = tier.beneficiaries.map((b) => b.payoutAmount).sort();
      expect(amounts).toEqual(['6.00', '6.00', '6.00']); // 20 / 3 cut; 2 stays with the company
    }
  });

  it.each([1, 2, 3, 7, 13])(
    'R12 preview beneficiary by beneficiary equals the payout (N=%i extra members, 3 GMVs), before and after the snapshot',
    async (extra) => {
      // ids inserted in DESCENDING order: any preview that follows insertion order instead of userId order differs
      const ids = Array.from({ length: extra }, (_, i) => `00000000-0000-4000-8000-${String(100 + i).padStart(12, '0')}`).reverse();
      for (const id of ids) {
        await ds.getRepository(User).insert({
          id, email: `${id}@mq.test`, passwordHash: 'h', fullName: 'x', roles: [UserRole.BUYER],
          status: 'ACTIVE', mlmRank: 10, referrerId: null, regionCode: 'TW',
        } as never);
        await walletLedger.ensureWallet(id);
      }
      const tier5 = async () => (await overviewAt()).find((x) => x.periodKey === Q)!.globalFund.tiers.find((t) => t.tier === 5)!;
      const wipe = () => ds.query(`DELETE FROM settlement_batches; DELETE FROM quarterly_rank_snapshots; DELETE FROM commission_ledger; DELETE FROM wallet_transactions; DELETE FROM global_fund_settlements; DELETE FROM quarterly_fx_locks; DELETE FROM commission_base_orders`);
      for (const gmv of ['1000.00', '1000.07', '33.33']) {
        await wipe();
        await ds.query(`UPDATE orders SET subtotal='${gmv}'`);
        const before = await tier5();
        await job.ensureRankSnapshot(Q);
        const afterSnap = await tier5();
        await job.runForQuarter(Q);
        const rows = await ds.query(`SELECT beneficiary_user_id AS u, payout_amount AS a FROM commission_ledger WHERE meta::jsonb->>'tier'='5'`);
        const paid = new Map<string, string>(rows.map((r: { u: string; a: string }) => [r.u, Number(r.a).toFixed(2)]));
        expect(paid.size).toBe(extra + 1);
        for (const view of [before, afterSnap]) {
          expect(view.beneficiaries).toHaveLength(extra + 1);
          for (const b of view.beneficiaries) expect(b.payoutAmount).toBe(paid.get(b.userId));
        }
      }
    },
  );

  const seedBatch = (status: 'RUNNING' | 'FAILED' | 'COMPLETED') =>
    ds.getRepository(SettlementBatch).insert({
      periodYearMonth: Q, policyKey: QUARTERLY_GLOBAL_POLICY_KEY, status, lockedAt: new Date(), meta: {},
    } as never);

  it('R13 a batch left RUNNING by a dead process: a 409 BATCH_ALREADY_RUNNING with the period, no side effect, with or without the flag', async () => {
    await seedBatch('RUNNING');
    for (const opts of [undefined, { acceptCurrentRanks: true, actor }]) {
      const err = await job.runForQuarter(Q, opts).then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(BatchAlreadyRunningException);
      expect(err).toMatchObject({ code: 'BATCH_ALREADY_RUNNING' });
      expect((err as BatchAlreadyRunningException).getStatus()).toBe(409);
      const { message } = ((err as BatchAlreadyRunningException).getResponse() as { error: { message: string } }).error;
      expect(message).toContain(Q);
      expect(message).toContain('FAILED');
    }
    expect(await count('quarterly_rank_snapshots')).toBe(0);
    expect(await count('commission_ledger')).toBe(0);
    expect(await count('wallet_transactions')).toBe(0);
    expect(await count('global_fund_settlements')).toBe(0);
    expect(await count('settlement_batches')).toBe(1);
    expect(await ds.query(`SELECT status FROM settlement_batches`)).toEqual([{ status: 'RUNNING' }]);
  });

  it('R14 after the operator sets the stuck batch to FAILED, the rerun pays exactly once and a further run is skipped', async () => {
    await seedBatch('RUNNING');
    await expect(job.runForQuarter(Q, { acceptCurrentRanks: true, actor })).rejects.toMatchObject({ code: 'BATCH_ALREADY_RUNNING' });
    await ds.query(`UPDATE settlement_batches SET status='FAILED' WHERE policy_key='${QUARTERLY_GLOBAL_POLICY_KEY}' AND period_year_month='${Q}' AND status='RUNNING'`);
    expect((await job.runForQuarter(Q, { acceptCurrentRanks: true, actor })).status).toBe('COMPLETED');
    expect(await count('commission_ledger')).toBe(6);
    expect(await sumLedger()).toBe(120);
    expect((await job.runForQuarter(Q, { acceptCurrentRanks: true, actor })).status).toBe('SKIPPED_ALREADY_COMPLETED');
    expect(await count('commission_ledger')).toBe(6);
    expect(await count('wallet_transactions')).toBe(6);
  });

  it('R15 the batch INSERT loses a race (unique violation): the batch is read back, RUNNING is a 409 and COMPLETED a skip, never a raw 23505', async () => {
    const batches = (job as unknown as { batches: { findOne: (o: unknown) => Promise<unknown> } }).batches;
    await job.ensureRankSnapshot(Q);
    for (const [status, expected] of [['RUNNING', 'BATCH_ALREADY_RUNNING'], ['COMPLETED', 'SKIPPED_ALREADY_COMPLETED']] as const) {
      await ds.query(`DELETE FROM settlement_batches`);
      await seedBatch(status);
      // the run looked before the winner inserted: it saw nothing, then its INSERT hit the unique index
      jest.spyOn(batches, 'findOne').mockResolvedValueOnce(null);
      const r = await job.runForQuarter(Q).then((v) => v.status, (e: { code?: string }) => e.code);
      expect(r).toBe(expected);
      expect(await count('commission_ledger')).toBe(0);
    }
  });

  it('R16 eight concurrent flagged runs: every one ends paid, skipped or BATCH_ALREADY_RUNNING (no raw unique error), paid once', async () => {
    const rs = await Promise.allSettled(Array.from({ length: 8 }, () => job.runForQuarter(Q, { acceptCurrentRanks: true, actor })));
    for (const r of rs) {
      if (r.status === 'rejected') expect((r.reason as { code?: string }).code).toBe('BATCH_ALREADY_RUNNING');
    }
    expect(rs.some((r) => r.status === 'fulfilled')).toBe(true);
    expect(await count('commission_ledger')).toBe(6);
    expect(await sumLedger()).toBe(120);
    expect(await count('settlement_batches')).toBe(1);
  });

  it('R17 a failure in the run AND in the staff alert keeps the original error (fx boom, not the alert error)', async () => {
    await job.ensureRankSnapshot(Q);
    fxFail = true;
    notify.toPayoutStaff.mockRejectedValue(new Error('notify down'));
    await expect(job.runForQuarter(Q)).rejects.toThrow('fx boom');
    expect((await ds.query(`SELECT status, meta::jsonb->>'error' AS e FROM settlement_batches`))[0]).toEqual({ status: 'FAILED', e: 'fx boom' });
  });

  describe('quarterHasNoVolume boundaries (through SKIPPED_NO_VOLUME vs refusal, no snapshot, no flag)', () => {
    const setOrder = (sql: string) => ds.query(`UPDATE orders SET ${sql}`);
    const refused = () => job.runForQuarter(Q).then((r) => r.status, (e: { code?: string }) => e.code);

    it('an order eligible exactly at the quarter start counts (inclusive): the quarter has volume', async () => {
      await setOrder(`sales_eligible_at='2026-06-30T16:00:00Z'`);
      expect(await refused()).toBe('GLOBAL_RANK_SNAPSHOT_MISSING');
    });
    it('an order eligible exactly at the quarter end does not count (exclusive): no volume', async () => {
      await setOrder(`sales_eligible_at='2026-09-30T16:00:00Z'`);
      expect(await refused()).toBe('SKIPPED_NO_VOLUME');
    });
    it('the last millisecond of the quarter counts', async () => {
      await setOrder(`sales_eligible_at='2026-09-30T15:59:59.999Z'`);
      expect(await refused()).toBe('GLOBAL_RANK_SNAPSHOT_MISSING');
    });
    it('the millisecond before the quarter start does not count', async () => {
      await setOrder(`sales_eligible_at='2026-06-30T15:59:59.999Z'`);
      expect(await refused()).toBe('SKIPPED_NO_VOLUME');
    });
    it('a REFUNDED order does not count', async () => {
      await setOrder(`status='REFUNDED'`);
      expect(await refused()).toBe('SKIPPED_NO_VOLUME');
    });
    it('an order never made eligible does not count', async () => {
      await setOrder(`sales_eligible_at=NULL`);
      expect(await refused()).toBe('SKIPPED_NO_VOLUME');
    });
  });

  it('R9 after paying: ledger total is 120.00 and wallet movements exist', async () => {
    await job.ensureRankSnapshot(Q);
    await job.runForQuarter(Q);
    expect(await sumLedger()).toBe(120);
    expect(await walletSum()).toBeGreaterThan(0);
  });
});
