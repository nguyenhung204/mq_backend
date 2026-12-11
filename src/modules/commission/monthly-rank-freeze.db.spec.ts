import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { MonthlySnapshotRank1724860000000 } from '../../database/migrations/1724860000000-MonthlySnapshotRank';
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
import { CommissionReportService } from './commission-report.service';
import { CommissionBaseOrder } from './entities/commission-base-order.entity';
import { CommissionLedger } from './entities/commission-ledger.entity';
import { MonthlyVolumeSnapshot } from './entities/monthly-volume-snapshot.entity';
import { QuarterlyFxLock } from './entities/quarterly-fx-lock.entity';
import { GlobalFundSettlement, SettlementBatch } from './entities/settlement-batch.entity';
import { MonthlyCommissionJob } from './monthly-commission.job';

/**
 * MQ-09 (real PG): TEAM is paid on the ranks of the month's settlement, those ranks are stored, and a later rank change
 * never changes that month, neither on a re-run of a settled month nor on the retry of a run that failed half way.
 */
const RUN_DB = Boolean(process.env.TEST_DB_URL);
const MONTH = '2026-10';

(RUN_DB ? describe : describe.skip)('MQ-09 monthly TEAM uses the ranks of the settlement', () => {
  let ds: DataSource;
  let monthly: MonthlyCommissionJob;
  let commissions: CommissionLedgerService;
  let report: CommissionReportService;
  const prevHold = process.env.COMMISSION_PAYOUT_HOLD;
  const noop = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), toUser: jest.fn(), toPayoutStaff: jest.fn() };
  const rateTable = new Map([
    [1, { team: 0, referral: 0 }],
    [3, { team: 0.03, referral: 0 }],
    [5, { team: 0.05, referral: 0 }],
  ]);
  const rankConfig = { getRateTable: async () => rateTable, getGlobalFundTiers: async () => [] };
  const finance = { getGlobalFundPercent: async () => 0.02 };

  beforeAll(async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    ds = await openScratchDb('t_mq09', {
      entities: [
        User, MlmClosure, Order, OrderStatusHistory, RmaRequest, Wallet, WalletTransaction, CommissionLedger,
        CommissionBaseOrder, MonthlyVolumeSnapshot, SettlementBatch, GlobalFundSettlement, QuarterlyFxLock, Region,
      ],
      synchronize: true,
    });
    commissions = new CommissionLedgerService(
      ds.getRepository(CommissionLedger),
      new WalletLedgerService(ds.getRepository(Wallet), ds.getRepository(WalletTransaction)),
      noop as never,
      noop as never,
    );
    monthly = new MonthlyCommissionJob(
      ds.getRepository(Order), ds.getRepository(User), ds.getRepository(MlmClosure),
      ds.getRepository(MonthlyVolumeSnapshot), ds.getRepository(CommissionLedger), ds.getRepository(SettlementBatch),
      commissions, rankConfig as never, noop as never, noop as never,
      { get: async () => false } as never,
    );
    report = new CommissionReportService(
      ds.getRepository(Order), ds.getRepository(User), ds.getRepository(CommissionLedger),
      ds.getRepository(GlobalFundSettlement), ds.getRepository(QuarterlyFxLock), finance as never, rankConfig as never,
      { get: async () => false } as never,
    );
  }, 60000);
  afterAll(async () => {
    if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
    else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
    await dropScratchDb(ds);
  });
  beforeEach(async () => {
    jest.restoreAllMocks();
    const tables = ds.entityMetadatas.map((m) => `"${m.tableName}"`).join(', ');
    await ds.query(`TRUNCATE ${tables} RESTART IDENTITY CASCADE`);
    await ds.query(`INSERT INTO regions (code, name, iana_tz) VALUES ('TW','Taiwan','Asia/Taipei')`);
  });

  /** B (rank 5) referred the buyer C, who bought for 10,000 in October. */
  async function world() {
    const [b, c] = [randomUUID(), randomUUID()];
    const closure = new MlmClosureService(ds.getRepository(MlmClosure));
    for (const [id, rank, ref] of [[b, 5, null], [c, 1, b]] as const) {
      await ds.getRepository(User).insert({
        id, email: `${id}@mq.test`, passwordHash: 'h', fullName: 'x', roles: [UserRole.BUYER],
        status: UserStatus.ACTIVE, mlmRank: rank, referrerId: ref, regionCode: 'TW',
      } as never);
      await closure.syncOnRegister(id, ref);
    }
    await ds.getRepository(Order).insert({
      id: randomUUID(), code: 'MQ09', regionCode: 'TW', buyerId: c, shopId: randomUUID(), status: 'DELIVERED',
      paymentMethod: 'BANK_TRANSFER', subtotal: '10000.00', shippingFee: '0.00', total: '10000.00', currency: 'TWD',
      salesEligibleAt: new Date('2026-10-10T04:00:00Z'), shippingAddress: { fullName: 'x', phone: '1', line1: 'a', city: 'c' },
    } as never);
    return { b, c };
  }
  const demote = (id: string) => ds.getRepository(User).update(id, { mlmRank: 3 });
  const teamRows = () =>
    ds.query(
      `SELECT beneficiary_user_id AS user, beneficiary_rank AS rank, payout_amount::text AS pay FROM commission_ledger WHERE type = 'TEAM' ORDER BY id`,
    );
  const storedRank = async (userId: string) =>
    (await ds.query(`SELECT mlm_rank FROM monthly_volume_snapshots WHERE user_id = $1 AND year_month = $2`, [userId, MONTH]))[0]?.mlm_rank;

  it('the migration adds the column to an existing table, can run twice, and goes down', async () => {
    const runner = ds.createQueryRunner();
    const migration = new MonthlySnapshotRank1724860000000();
    const has = () => runner.hasColumn('monthly_volume_snapshots', 'mlm_rank');
    try {
      await migration.down(runner);
      expect(await has()).toBe(false);
      await migration.up(runner);
      await migration.up(runner);
      expect(await has()).toBe(true);
    } finally {
      await runner.release();
    }
  });

  it('a settled month is not recalculated after a demotion', async () => {
    const { b } = await world();
    await monthly.runForMonth(MONTH);
    const before = await teamRows();
    expect(before).toEqual([{ user: b, rank: 5, pay: '500.00' }]);
    await demote(b);
    expect((await monthly.runForMonth(MONTH)).status).toBe('SKIPPED_ALREADY_COMPLETED');
    expect(await teamRows()).toEqual(before);
    expect(await storedRank(b)).toBe(5);
  });

  it('the retry of a run that failed pays on the ranks of the first attempt', async () => {
    const { b } = await world();
    jest.spyOn(commissions, 'creditIdempotent').mockRejectedValueOnce(new Error('boom'));
    await expect(monthly.runForMonth(MONTH)).rejects.toThrow('boom');
    await demote(b);
    expect((await monthly.runForMonth(MONTH)).status).toBe('COMPLETED');
    expect(await teamRows()).toEqual([{ user: b, rank: 5, pay: '500.00' }]);
    expect(await storedRank(b)).toBe(5);
  });

  /** B (rank 5, 5%) with two buyers under it, 10 TWD each: 0.5 + 0.5, so B is owed exactly 1. */
  async function twoLeaves() {
    const [b, c, d] = [randomUUID(), randomUUID(), randomUUID()].sort();
    const closure = new MlmClosureService(ds.getRepository(MlmClosure));
    for (const [id, rank, ref] of [[b, 5, null], [c, 1, b], [d, 1, b]] as const) {
      await ds.getRepository(User).insert({
        id, email: `${id}@mq.test`, passwordHash: 'h', fullName: 'x', roles: [UserRole.BUYER],
        status: UserStatus.ACTIVE, mlmRank: rank, referrerId: ref, regionCode: 'TW',
      } as never);
      await closure.syncOnRegister(id, ref);
    }
    return { b, c, d, orderC: await buy(c, '10.00'), orderD: await buy(d, '10.00') };
  }
  async function buy(buyerId: string, amount: string) {
    const id = randomUUID();
    await ds.getRepository(Order).insert({
      id, code: id.slice(0, 8), regionCode: 'TW', buyerId, shopId: randomUUID(), status: 'DELIVERED',
      paymentMethod: 'BANK_TRANSFER', subtotal: amount, shippingFee: '0.00', total: amount, currency: 'TWD',
      salesEligibleAt: new Date('2026-10-10T04:00:00Z'), shippingAddress: { fullName: 'x', phone: '1', line1: 'a', city: 'c' },
    } as never);
    return id;
  }
  const teamPaid = async (userId: string) =>
    Number((await ds.query(
      `SELECT COALESCE(SUM(payout_amount), 0) AS s FROM commission_ledger WHERE type = 'TEAM' AND status = 'CREDITED' AND beneficiary_user_id = $1`,
      [userId],
    ))[0].s);
  /** the first run pays the first line, then fails */
  function failOnSecondLine() {
    const real = commissions.creditIdempotent.bind(commissions);
    let calls = 0;
    jest.spyOn(commissions, 'creditIdempotent').mockImplementation(async (input) => {
      calls += 1;
      if (calls === 2) throw new Error('boom');
      return real(input);
    });
  }

  it('BUG-001: an order that appears between a failed run and its retry never makes the month pay more than it owes', async () => {
    const { b, d } = await twoLeaves();
    failOnSecondLine();
    await expect(monthly.runForMonth(MONTH)).rejects.toThrow('boom');
    expect(await teamPaid(b)).toBe(1);
    await buy(d, '2.00'); // d is now worth 0.6, more than c: a recalculation would give d the unit c already got
    jest.restoreAllMocks();
    expect((await monthly.runForMonth(MONTH)).status).toBe('COMPLETED');
    expect(await teamPaid(b)).toBe(1);
    // one calculation, one base: the refund rules treat the month's lines of B as one bonus
    expect(await ds.query(`SELECT COUNT(DISTINCT meta->>'baseRunId')::int AS n FROM commission_ledger WHERE type = 'TEAM'`)).toEqual([{ n: 1 }]);
  });

  it('BUG-001: a refund between the failed run and the retry is still taken back', async () => {
    const { b, orderD } = await twoLeaves();
    failOnSecondLine();
    await expect(monthly.runForMonth(MONTH)).rejects.toThrow('boom');
    jest.restoreAllMocks();
    await ds.query(`UPDATE orders SET status = 'REFUNDED', sales_eligible_at = NULL, sales_eligible_before_refund_at = '2026-10-10T04:00:00Z' WHERE id = $1`, [orderD]);
    await commissions.reconcileRefundForOrder(orderD);
    await monthly.runForMonth(MONTH);
    await commissions.retryPendingReversals();
    expect(await teamPaid(b)).toBe(0); // only c's 10 TWD is left: 0.5 -> 0
  });

  it('the monthly report lists the rank used for every member of the settlement, also after a demotion', async () => {
    const { b, c } = await world();
    await monthly.runForMonth(MONTH);
    await demote(b);
    const { team } = await report.getCommissionReport(MONTH);
    expect(team.users.map((u) => [u.userId, u.mlmRank])).toEqual([[b, 5]]);
    expect(team.ranksUsed.map((u) => [u.userId, u.mlmRank])).toEqual([[b, 5], [c, 1]]);
    expect((await report.getCommissionReport('2026-09')).team.ranksUsed).toEqual([]);
  });
});
