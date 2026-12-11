import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { MlmClosure } from '../mlm/entities/mlm-closure.entity';
import { OrderStatusHistory } from '../orders/entities/order-status-history.entity';
import { Order } from '../orders/entities/order.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { Region } from '../regions/entities/region.entity';
import { SystemSettingHistory } from '../settings/entities/system-setting-history.entity';
import { SystemSetting } from '../settings/entities/system-setting.entity';
import { SettingsService } from '../settings/settings.service';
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
import { nextYearMonth } from './loyalty-bonus';

/**
 * MQ-08 (real PG): 全勤獎 is off by default; once on, 12 consecutive months (counted from the month it was switched on)
 * with one single order >= 2,000 pay 28,000, again after every 12; a refund that empties a month takes it all back.
 */
const RUN_DB = Boolean(process.env.TEST_DB_URL);

(RUN_DB ? describe : describe.skip)('MQ-08 12-month bonus', () => {
  let ds: DataSource;
  let monthly: MonthlyCommissionJob;
  let commissions: CommissionLedgerService;
  let report: CommissionReportService;
  let settings: SettingsService;
  let buyer: string;
  const prevHold = process.env.COMMISSION_PAYOUT_HOLD;
  const noop = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), toUser: jest.fn(), toPayoutStaff: jest.fn() };
  const rankConfig = { getRateTable: async () => new Map(), getGlobalFundTiers: async () => [] };
  const finance = { getGlobalFundPercent: async () => 0.02 };
  const admin = { id: randomUUID(), email: 'sa@mq.test' } as never;

  beforeAll(async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    ds = await openScratchDb('t_mq08', {
      entities: [
        User, MlmClosure, Order, OrderStatusHistory, RmaRequest, Wallet, WalletTransaction, CommissionLedger,
        CommissionBaseOrder, MonthlyVolumeSnapshot, SettlementBatch, GlobalFundSettlement, QuarterlyFxLock, Region,
        SystemSetting, SystemSettingHistory,
      ],
      synchronize: true,
    });
  }, 60000);
  afterAll(async () => {
    if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
    else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
    await dropScratchDb(ds);
  });
  beforeEach(async () => {
    const tables = ds.entityMetadatas.map((m) => `"${m.tableName}"`).join(', ');
    await ds.query(`TRUNCATE ${tables} RESTART IDENTITY CASCADE`);
    await ds.query(`INSERT INTO regions (code, name, iana_tz) VALUES ('TW','Taiwan','Asia/Taipei')`);
    // new instances: no settings cache from the test before
    settings = new SettingsService(ds, noop as never);
    commissions = new CommissionLedgerService(
      ds.getRepository(CommissionLedger),
      new WalletLedgerService(ds.getRepository(Wallet), ds.getRepository(WalletTransaction)),
      noop as never,
      noop as never,
    );
    monthly = new MonthlyCommissionJob(
      ds.getRepository(Order), ds.getRepository(User), ds.getRepository(MlmClosure),
      ds.getRepository(MonthlyVolumeSnapshot), ds.getRepository(CommissionLedger), ds.getRepository(SettlementBatch),
      commissions, rankConfig as never, noop as never, noop as never, settings,
    );
    report = new CommissionReportService(
      ds.getRepository(Order), ds.getRepository(User), ds.getRepository(CommissionLedger),
      ds.getRepository(GlobalFundSettlement), ds.getRepository(QuarterlyFxLock), finance as never, rankConfig as never,
      settings,
    );
    buyer = randomUUID();
    await ds.getRepository(User).insert({
      id: buyer, email: `${buyer}@mq.test`, passwordHash: 'h', fullName: 'x', roles: [UserRole.BUYER],
      status: UserStatus.ACTIVE, mlmRank: 1, regionCode: 'TW',
      // data of the removed rule: never read, never written
      consecutiveQualifyingMonths: 11, lastLoyaltyQualifiedMonth: '2026-12',
    } as never);
  });

  /** Switches the bonus and dates that change inside month `ym`. */
  async function turn(on: boolean, ym: string) {
    await settings.set(admin, 'loyaltyBonusEnabled', on, 'test');
    await ds.query(
      `UPDATE system_settings_history SET at = $1 WHERE id = (SELECT id FROM system_settings_history ORDER BY at DESC LIMIT 1)`,
      [`${ym}-15T04:00:00Z`],
    );
  }

  async function order(ym: string, subtotal = 2000): Promise<string> {
    const id = randomUUID();
    await ds.getRepository(Order).insert({
      id, code: id.slice(0, 8), regionCode: 'TW', buyerId: buyer, shopId: randomUUID(), status: 'DELIVERED',
      paymentMethod: 'BANK_TRANSFER', subtotal: subtotal.toFixed(2), shippingFee: '0.00', total: subtotal.toFixed(2),
      currency: 'TWD', salesEligibleAt: new Date(`${ym}-10T04:00:00Z`),
      shippingAddress: { fullName: 'x', phone: '1', line1: 'a', city: 'c' },
    } as never);
    return id;
  }

  const months = (from: string, n: number) => {
    const out = [from];
    while (out.length < n) out.push(nextYearMonth(out[out.length - 1]));
    return out;
  };

  /** One 2,000 order in each month, then the settlement of that month. Returns the order ids. */
  async function buyAndSettle(list: string[]): Promise<string[]> {
    const ids: string[] = [];
    for (const m of list) {
      ids.push(await order(m));
      await monthly.runForMonth(m);
    }
    return ids;
  }

  const rows = () =>
    ds.query(
      `SELECT period_year_month AS month, payout_amount::text AS pay, status FROM commission_ledger
        WHERE type = 'LOYALTY' AND idempotency_key LIKE 'LOYALTY:%' ORDER BY period_year_month`,
    );
  const balance = async () => Number((await ds.query(`SELECT available_balance AS balance FROM wallets WHERE user_id = $1`, [buyer]))[0]?.balance ?? 0);
  const refund = async (orderId: string) => {
    await ds.query(
      `UPDATE orders SET status = 'REFUNDED', sales_eligible_before_refund_at = sales_eligible_at, sales_eligible_at = NULL WHERE id = $1`,
      [orderId],
    );
    await commissions.reconcileRefundForOrder(orderId);
  };

  it('off by default: 12 qualifying months pay nothing and the report has no block', async () => {
    await buyAndSettle(months('2027-01', 12));
    expect(await rows()).toEqual([]);
    expect((await report.getCommissionReport('2027-12')).loyalty).toBeUndefined();
  });

  it('on in March: March is month 1, month 12 pays 28,000, earlier orders and the old counters do not count', async () => {
    await order('2027-01');
    await order('2027-02');
    await turn(true, '2027-03');
    await buyAndSettle(months('2027-03', 11)); // March..January: 11 months
    expect(await rows()).toEqual([]);
    await buyAndSettle(['2028-02']);
    expect(await rows()).toEqual([{ month: '2028-02', pay: '28000.00', status: 'CREDITED' }]);
    expect(await balance()).toBe(28000);
    expect(noop.toUser).toHaveBeenCalledWith(
      buyer,
      'Loyalty Bonus Earned',
      'Congratulations! You completed 12 consecutive qualifying months and earned a 28,000 points loyalty bonus.',
      'COMMISSION_LOYALTY_CREDITED',
      expect.anything(),
    );
    const user = await ds.getRepository(User).findOneByOrFail({ id: buyer });
    expect([user.consecutiveQualifyingMonths, user.lastLoyaltyQualifiedMonth]).toEqual([11, '2026-12']);
    expect((await report.getCommissionReport('2028-02')).loyalty).toMatchObject({ totalPayout: '28000.00' });
    expect((await monthly.listMonthlyOverview(36)).find((r) => r.yearMonth === '2028-02')?.credited.loyaltyCount).toBe(1);
  });

  it('pays again after every 12 months, and a month run twice adds nothing', async () => {
    await turn(true, '2027-01');
    await buyAndSettle(months('2027-01', 24));
    await ds.query(`DELETE FROM settlement_batches WHERE period_year_month = '2028-12'`);
    await monthly.runForMonth('2028-12');
    expect((await rows()).map((r: { month: string }) => r.month)).toEqual(['2027-12', '2028-12']);
    expect(await balance()).toBe(56000);
  });

  it('a missed month, or a month of only small orders, restarts the count', async () => {
    await turn(true, '2027-01');
    await buyAndSettle(months('2027-01', 6));
    for (let i = 0; i < 5; i++) await order('2027-07', 500); // 2,500 together, no single order
    await monthly.runForMonth('2027-07');
    await buyAndSettle(months('2027-08', 11));
    expect(await rows()).toEqual([]);
    await buyAndSettle(['2028-07']);
    expect(await rows()).toHaveLength(1);
  });

  it('off stops new months; on again counts from the new month', async () => {
    await turn(true, '2027-01');
    await buyAndSettle(months('2027-01', 11));
    await turn(false, '2027-12');
    await buyAndSettle(['2027-12']);
    expect(await rows()).toEqual([]);
    await turn(true, '2028-01');
    await buyAndSettle(months('2028-01', 11));
    expect(await rows()).toEqual([]);
    await buyAndSettle(['2028-12']);
    expect((await rows()).map((r: { month: string }) => r.month)).toEqual(['2028-12']);
  });

  it('a refund before the 12th month breaks the chain', async () => {
    await turn(true, '2027-01');
    const ids = await buyAndSettle(months('2027-01', 11));
    await refund(ids[2]);
    await buyAndSettle(['2027-12']);
    expect(await rows()).toEqual([]);
  });

  it('a refund that empties a month takes all of it back, also below zero and also after the switch is off', async () => {
    await turn(true, '2027-01');
    const ids = await buyAndSettle(months('2027-01', 12));
    await ds.query(`UPDATE wallets SET available_balance = 100 WHERE user_id = $1`, [buyer]);
    await turn(false, '2028-01');
    await refund(ids[3]);
    expect(await rows()).toEqual([{ month: '2027-12', pay: '28000.00', status: 'VOID' }]);
    expect(await balance()).toBe(-27900);
    await commissions.reconcileRefundForOrder(ids[3]);
    expect(await balance()).toBe(-27900);
  });

  it('a refund keeps the bonus while the month still has another qualifying order, until that one goes too', async () => {
    await turn(true, '2027-01');
    const second = await order('2027-04', 3000);
    const small = await order('2027-05', 500);
    const ids = await buyAndSettle(months('2027-01', 12));
    await refund(ids[3]);
    await refund(small);
    expect(await rows()).toEqual([{ month: '2027-12', pay: '28000.00', status: 'CREDITED' }]);
    expect(await balance()).toBe(28000);
    await refund(second);
    expect((await rows())[0].status).toBe('VOID');
    expect(await balance()).toBe(0);
  });

  /** A partial refund (only possible on requests approved before MQ-02): the order stays DELIVERED. */
  const partialRefund = async (orderId: string, amount: number) => {
    await ds.getRepository(RmaRequest).insert({
      orderId, buyerId: buyer, shopId: randomUUID(), status: 'COMPLETED', reason: 'x', refundAmount: amount.toFixed(2),
      bankInfo: { bankName: 'b', accountNumber: '1', accountName: 'x' },
    } as never);
    await commissions.reconcileRefundForOrder(orderId);
  };

  it('BUG-009: a partial refund that leaves the order below 2,000 breaks the chain', async () => {
    await turn(true, '2027-01');
    const ids = await buyAndSettle(months('2027-01', 11));
    await partialRefund(ids[2], 1);
    await buyAndSettle(['2027-12']);
    expect(await rows()).toEqual([]);
  });

  it('BUG-009: after payment, such a partial refund takes all of the bonus back', async () => {
    await turn(true, '2027-01');
    const ids = await buyAndSettle(months('2027-01', 12));
    await partialRefund(ids[3], 500);
    expect((await rows())[0].status).toBe('VOID');
    expect(await balance()).toBe(0);
  });

  it('a partial refund that still leaves 2,000 keeps the bonus', async () => {
    await turn(true, '2027-01');
    const big = await order('2027-04', 3000);
    await buyAndSettle(months('2027-01', 12));
    await partialRefund(big, 1000);
    expect((await rows())[0].status).toBe('CREDITED');
    expect(await balance()).toBe(28000);
  });

  it('a held bonus is cancelled by the refund', async () => {
    process.env.COMMISSION_PAYOUT_HOLD = 'true';
    try {
      await turn(true, '2027-01');
      const ids = await buyAndSettle(months('2027-01', 12));
      expect((await rows())[0].status).toBe('PENDING');
      await refund(ids[11]);
      expect((await rows())[0].status).toBe('VOID');
      expect(await balance()).toBe(0);
    } finally {
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
    }
  });

  it('the history lists the months from the switch on with the current streak', async () => {
    await turn(true, '2026-01');
    await buyAndSettle(months('2026-01', 12));
    const h = await report.getLoyaltyHistory(buyer, 36);
    expect(h).toMatchObject({ enabled: true, countingFromMonth: '2026-01', completedCycles: 1 });
    expect(h.months.find((m) => m.yearMonth === '2026-12')).toMatchObject({ qualified: true, streakAfter: 12 });
    expect(h.bonusEntries).toHaveLength(1);
    await turn(false, '2027-01');
    expect(await report.getLoyaltyHistory(buyer)).toMatchObject({ enabled: false, months: [], completedCycles: 1 });
  });
});
