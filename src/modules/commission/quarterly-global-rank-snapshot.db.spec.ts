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
import { QuarterlyGlobalFundJob } from './quarterly-global-fund.job';

/**
 * Spec 5 and 12: GLOBAL of a closed quarter pays on the ranks frozen at the cutoff. A closed quarter with no snapshot is
 * refused (no batch, no ledger, no wallet movement) unless an admin explicitly accepts the current ranks. Real DB.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('GLOBAL settlement needs the frozen rank snapshot (real DB)', () => {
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
  const fxStub = {
    getLatestRates: async () => ({ rates: { TWD: 1, USD: 0.0312 }, asOf: '2026-11-22T00:00:00.000Z' }),
    resolveRatesAsOf: async (asOf: Date) => ({
      rates: { TWD: 1, USD: 0.0312, MYR: 0.14, SGD: 0.042, VND: 780 },
      source: 'stub',
      asOf: asOf.toISOString(),
    }),
  };
  const financeStub = { getPointUsdValue: async () => 0.99999, getGlobalFundPercent: async () => 0.02 };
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
    ds = await openScratchDb('t_global_rank_snapshot', {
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
    await dropScratchDb(ds, 't_global_rank_snapshot');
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

  it('(a) closed quarter, no snapshot, no flag: refused with a clear code, 0 batch / 0 ledger / 0 wallet tx, audited and staff alerted', async () => {
    await expect(job.runForQuarter(Q)).rejects.toMatchObject({ code: 'GLOBAL_RANK_SNAPSHOT_MISSING' });
    await noSideEffects();
    expect(await count('quarterly_rank_snapshots')).toBe(0); // I5: nothing captured today's ranks
    expect(audit.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'commission.quarterly_global', outcome: 'failure', resourceId: Q }),
    );
    expect(notify.toPayoutStaff).toHaveBeenCalledTimes(1);
    // an explicit false is the same as the default
    await expect(job.runForQuarter(Q, { acceptCurrentRanks: false })).rejects.toMatchObject({
      code: 'GLOBAL_RANK_SNAPSHOT_MISSING',
    });
    // payGlobalFunds never captures either (no silent fallback)
    await expect(job.payGlobalFunds(Q)).rejects.toMatchObject({ code: 'GLOBAL_RANK_SNAPSHOT_MISSING' });
    await noSideEffects();
    expect(await count('quarterly_rank_snapshots')).toBe(0);
  });

  it('(b) acceptCurrentRanks=true: captures the current ranks, marks them captured late with who did it, and pays', async () => {
    const r = await job.runForQuarter(Q, { acceptCurrentRanks: true, actor });
    expect(r.status).toBe('COMPLETED');
    expect(await count('quarterly_rank_snapshots')).toBe(1);
    const batch = await ds.getRepository(SettlementBatch).findOneOrFail({ where: { periodYearMonth: Q } });
    expect(batch.meta).toMatchObject({ rankSnapshotCapturedLate: { by: actor.email } });
    expect(audit.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'commission.quarterly_global.rank_snapshot_captured_late',
        actorId: actor.id,
        resourceId: Q,
      }),
    );
    expect(await count('commission_ledger')).toBe(6); // 6 tiers x one member
    // I1: pool 20.00 per tier, nothing lost
    expect(Number((await ds.query(`SELECT SUM(payout_amount) AS s FROM commission_ledger`))[0].s)).toBe(120);
  });

  it('(c) a snapshot taken before the rank change decides the payout, not today\'s ranks', async () => {
    await job.ensureRankSnapshot(Q); // the 00:00 cron: member is R10
    await ds.query(`UPDATE users SET mlm_rank = 1 WHERE id = $1`, [member]);
    expect((await job.runForQuarter(Q)).status).toBe('COMPLETED');
    expect(await count('commission_ledger')).toBe(6);
    const rows = await ds.query(`SELECT beneficiary_rank FROM commission_ledger`);
    expect(rows.every((x: { beneficiary_rank: number }) => x.beneficiary_rank === 10)).toBe(true);
    expect(audit.warn).not.toHaveBeenCalled(); // not a late capture
    const batch = await ds.getRepository(SettlementBatch).findOneOrFail({ where: { periodYearMonth: Q } });
    expect(batch.meta).not.toHaveProperty('rankSnapshotCapturedLate');
  });

  it('(d) a re-run changes nothing (with or without the flag)', async () => {
    await job.ensureRankSnapshot(Q);
    await job.runForQuarter(Q);
    const before = [await count('commission_ledger'), await count('wallet_transactions'), await count('settlement_batches'), await count('global_fund_settlements')];
    expect((await job.runForQuarter(Q)).status).toBe('SKIPPED_ALREADY_COMPLETED');
    expect((await job.runForQuarter(Q, { acceptCurrentRanks: true, actor })).status).toBe('SKIPPED_ALREADY_COMPLETED');
    expect([await count('commission_ledger'), await count('wallet_transactions'), await count('settlement_batches'), await count('global_fund_settlements')]).toEqual(before);
    expect(await count('quarterly_rank_snapshots')).toBe(1);
  });

  it('a quarter that is still open stays SKIPPED_QUARTER_OPEN and needs no snapshot', async () => {
    expect((await job.runForQuarter('2099Q4')).status).toBe('SKIPPED_QUARTER_OPEN');
    await noSideEffects();
  });
});
