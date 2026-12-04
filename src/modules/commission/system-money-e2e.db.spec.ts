import 'reflect-metadata';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import { DataSource } from 'typeorm';
import {
  CommissionLedgerStatus,
  CommissionType,
} from '../../common/constants/commission.constants';
import {
  ORDER_REFUNDED_EVENT,
  ORDER_SALES_ELIGIBLE_EVENT,
  OrderRefundedPayload,
  OrderSalesEligiblePayload,
} from '../../common/constants/order-events';
import { OrderStatus } from '../../common/constants/order-status';
import { PaymentMethod } from '../../common/constants/payment-method';
import { RmaStatus } from '../../common/constants/rma-status';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { RbacService } from '../../common/rbac/rbac.service';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { AppendOnlyTruncateGuard1724760000000 } from '../../database/migrations/1724760000000-AppendOnlyTruncateGuard';
import { DividendRates1724740000000 } from '../../database/migrations/1724740000000-DividendRates';
import { DividendSettlements1724830000000 } from '../../database/migrations/1724830000000-DividendSettlements';
import { DividendSlots1724750000000 } from '../../database/migrations/1724750000000-DividendSlots';
import { RefundCases1724800000000 } from '../../database/migrations/1724800000000-RefundCases';
import { SubAccounts1724820000000 } from '../../database/migrations/1724820000000-SubAccounts';
import { SystemSettings1724700000000 } from '../../database/migrations/1724700000000-SystemSettings';
import { AuditLog } from '../../infra/logging/audit-log.entity';
import { AuditLogRepository } from '../../infra/logging/audit-log.repository';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { AccountingExportService, ExportPlan, parseRange } from '../accounting-export/accounting-export.service';
import {
  ExportLimiter,
  InMemoryExportLimiter,
  RedisExportLimiter,
} from '../accounting-export/export-limiter';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { DividendLockService } from '../dividend/dividend-lock.service';
import { DividendRatesService } from '../dividend/dividend-rates.service';
import { DividendReportService } from '../dividend/dividend-report.service';
import { DividendSettlementService } from '../dividend/dividend-settlement.service';
import { DividendSlotsService } from '../dividend/dividend-slots.service';
import { DividendSettlementItem } from '../dividend/entities/dividend-settlement-item.entity';
import { DividendSettlement } from '../dividend/entities/dividend-settlement.entity';
import { MlmClosure } from '../mlm/entities/mlm-closure.entity';
import { MlmClosureService } from '../mlm/mlm-closure.service';
import { OrderProofFile } from '../orders/entities/order-proof-file.entity';
import { OrderStatusHistory } from '../orders/entities/order-status-history.entity';
import { Order } from '../orders/entities/order.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { SellerSettlement } from '../orders/entities/seller-settlement.entity';
import { RefundCaseEvent } from '../orders/refund-cases/entities/refund-case-event.entity';
import { RefundCase } from '../orders/refund-cases/entities/refund-case.entity';
import { parseRefundCaseFilter } from '../orders/refund-cases/refund-case-query';
import { RefundCaseRecorder } from '../orders/refund-cases/refund-case.recorder';
import { RefundCaseStatus } from '../orders/refund-cases/refund-case.constants';
import { RefundCasesService } from '../orders/refund-cases/refund-cases.service';
import { RmaRepository } from '../orders/rma/rma.repository';
import { RmaService } from '../orders/rma/rma.service';
import { SellerSettlementRepository } from '../orders/settlements/seller-settlement.repository';
import { OrderAccessService } from '../orders/shared/order-access.service';
import { OrderRepository } from '../orders/shared/order.repository';
import { OrderSalesEligibilityService } from '../orders/shared/order-sales-eligibility.service';
import { OrderStatusHistoryRepository } from '../orders/shared/order-status-history.repository';
import { Region } from '../regions/entities/region.entity';
import { RegionsService } from '../regions/regions.service';
import { SystemSettingHistory } from '../settings/entities/system-setting-history.entity';
import { SystemSetting } from '../settings/entities/system-setting.entity';
import { SettingsService } from '../settings/settings.service';
import { Shop } from '../shops/entities/shop.entity';
import { SubAccountInvite } from '../sub-accounts/entities/sub-account-invite.entity';
import { SubAccountsCoreService } from '../sub-accounts/sub-accounts-core.service';
import { User } from '../users/entities/user.entity';
import { UsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { Wallet } from '../wallet/entities/wallet.entity';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { CommissionLedgerService } from './commission-ledger.service';
import { CommissionBaseOrder } from './entities/commission-base-order.entity';
import { CommissionLedger } from './entities/commission-ledger.entity';
import { MonthlyVolumeSnapshot } from './entities/monthly-volume-snapshot.entity';
import { QuarterlyFxLock } from './entities/quarterly-fx-lock.entity';
import { QuarterlyRankSnapshot } from './entities/quarterly-rank-snapshot.entity';
import {
  GlobalFundSettlement,
  SettlementBatch,
} from './entities/settlement-batch.entity';
import { MonthlyCommissionJob } from './monthly-commission.job';
import { OrderRefundCommissionListener } from './order-refund-commission.listener';
import { QuarterlyGlobalFundJob } from './quarterly-global-fund.job';
import { ReferralCommissionListener } from './referral-commission.listener';

// ─── Independent BigInt Oracle (zero shared production calc imports) ─────────────────────────

const FX_NUM = 312n; // 0.0312
const FX_DEN = 10000n;
const PEG_NUM = 99999n; // 0.99999
const PEG_DEN = 100000n;
const FX_FLOAT = 0.0312;
const PEG_FLOAT = 0.99999;

const toCents = (v: string | number): bigint => {
  const s = typeof v === 'number' ? v.toFixed(2) : v.trim();
  const neg = s.startsWith('-');
  const body = neg ? s.slice(1) : s;
  const [w, f = ''] = body.split('.');
  const cents = BigInt(w || '0') * 100n + BigInt(f.padEnd(2, '0').slice(0, 2));
  return neg ? -cents : cents;
};

const fmtCents = (c: bigint): string => {
  const neg = c < 0n;
  const abs = neg ? -c : c;
  return `${neg ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
};

/** MQ-03: truncated to WHOLE points (returned in 1/100) */
const oraclePointsCents = (twdCents: bigint): bigint => {
  if (twdCents <= 0n) return 0n;
  return ((twdCents * FX_NUM * PEG_DEN) / (FX_DEN * PEG_NUM * 100n)) * 100n;
};

/** Referral: floor(subtotalCents * rateBps / 10000), then whole TWD (MQ-03) */
const oracleReferralTwdCents = (subtotalCents: bigint, rateBps: bigint): bigint =>
  ((subtotalCents * rateBps) / 1_000_000n) * 100n;

/** Cumulative floor clawback: floor(commCents * min(R_cum, T) / T) */
const oracleCumulativeClawbackCents = (
  commCents: bigint,
  cumRefundCents: bigint,
  orderTotalCents: bigint,
): bigint => {
  const r = cumRefundCents > orderTotalCents ? orderTotalCents : cumRefundCents;
  // MQ-03: a partial clawback takes whole units only; a full one takes everything
  return r >= orderTotalCents ? commCents : ((commCents * r) / (orderTotalCents * 100n)) * 100n;
};

/** Tax-inclusive net base: baseCents * 10000 / (10000 + taxBps), cut down to whole TWD (no tax: unchanged) */
const oracleAfterTaxCents = (baseCents: bigint, taxBps: bigint): bigint =>
  taxBps === 0n ? baseCents : ((baseCents * 100n) / (10000n + taxBps)) * 100n;

/** Dividend pool + per-account NTD floor + remainder */
function oracleDividendSplit(
  orderBasesCents: bigint[],
  taxBps: bigint,
  rateBps: bigint,
  accounts: Array<{ userId: string; slots: bigint }>,
) {
  let salesBaseBeforeTax = 0n;
  let salesBaseAfterTax = 0n;
  for (const b of orderBasesCents) {
    salesBaseBeforeTax += b;
    salesBaseAfterTax += oracleAfterTaxCents(b, taxBps);
  }
  const poolCents = (salesBaseAfterTax * rateBps) / 10000n;
  const totalSlots = accounts.reduce((acc, a) => acc + a.slots, 0n);
  const items = accounts.map((a) => {
    const shareNtd = (poolCents * a.slots) / (totalSlots * 100n);
    const amountCents = shareNtd * 100n;
    return {
      userId: a.userId,
      slots: a.slots,
      amountCents,
      pointsCents: oraclePointsCents(amountCents),
    };
  });
  const paidCents = items.reduce((acc, x) => acc + x.amountCents, 0n);
  const remainderCents = poolCents - paidCents;
  return {
    salesBaseBeforeTax,
    salesBaseAfterTax,
    poolCents,
    totalSlots,
    items,
    paidCents,
    remainderCents,
  };
}

function parseCsv(text: string): string[][] {
  expect(text.startsWith('\uFEFF')).toBe(true);
  const src = text.slice(1);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (q) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && src[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else cell += ch;
  }
  return rows;
}

const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)(
  'System-wide money verification E2E (Postgres 16 + Redis 7 + BigInt Oracle)',
  () => {
    jest.setTimeout(240000);

    let ds: DataSource;
    let redis: Redis | null = null;
    let limiter: ExportLimiter;
    let events: EventEmitter2;
    let audit: AuditLogger;
    let settings: SettingsService;
    let closureSvc: MlmClosureService;
    let walletLedger: WalletLedgerService;
    let usersRepo: UsersRepository;
    let usersSvc: UsersService;
    let subAccountsCore: SubAccountsCoreService;
    let commissionLedger: CommissionLedgerService;
    let referralListener: ReferralCommissionListener;
    let refundListener: OrderRefundCommissionListener;
    let salesEligibility: OrderSalesEligibilityService;
    let rmaSvc: RmaService;
    let refundCasesSvc: RefundCasesService;
    let monthlyJob: MonthlyCommissionJob;
    let quarterlyJob: QuarterlyGlobalFundJob;
    let dividendLocks: DividendLockService;
    let dividendRates: DividendRatesService;
    let dividendSlots: DividendSlotsService;
    let dividendReport: DividendReportService;
    let dividendSettlement: DividendSettlementService;
    let accountingExport: AccountingExportService;

    const notify = {
      toUser: jest.fn(async () => undefined),
      toPayoutStaff: jest.fn(async () => undefined),
      toShopOwner: jest.fn(async () => undefined),
      dispatch: jest.fn(async () => undefined),
    };
    const prevHold = process.env.COMMISSION_PAYOUT_HOLD;

    // Fixed clock in 2026Q4 so 2026Q3 (2026-07-01..2026-10-01 GMT+8) is closed and locked.
    const NOW_Q4 = new Date('2026-11-15T04:00:00.000Z');
    const ADMIN_ID = '00000000-0000-4000-8000-000000000001';
    const ADMIN_AUTH: AuthUser = {
      id: ADMIN_ID,
      email: 'admin@mq.test',
      roles: [UserRole.SUPER_ADMIN],
    } as AuthUser;

    // Rank config table: R1=0%/0%, R3=5% ref / 5% team, R5=8% ref / 10% team, R6=10% ref / 12% team
    const rankRateTable = new Map<number, { referral: number; team: number }>([
      [1, { referral: 0, team: 0 }],
      [3, { referral: 0.05, team: 0.05 }],
      [5, { referral: 0.08, team: 0.1 }],
      [6, { referral: 0.1, team: 0.12 }],
    ]);

    beforeAll(async () => {
      ds = await openScratchDb('t_money_e2e', {
        entities: [
          User,
          MlmClosure,
          SubAccountInvite,
          Shop,
          Order,
          OrderStatusHistory,
          OrderProofFile,
          RmaRequest,
          RefundCase,
          RefundCaseEvent,
          SellerSettlement,
          Wallet,
          WalletTransaction,
          CommissionLedger,
          CommissionBaseOrder,
          MonthlyVolumeSnapshot,
          SettlementBatch,
          GlobalFundSettlement,
          QuarterlyRankSnapshot,
          QuarterlyFxLock,
          SystemSetting,
          SystemSettingHistory,
          AuditLog,
          DividendSettlement,
          DividendSettlementItem,
          Region,
        ],
        synchronize: true,
      });

      const qr = ds.createQueryRunner();
      await qr.query('DROP TABLE IF EXISTS "refund_case_events"');
      await qr.query('DROP TABLE IF EXISTS "refund_cases"');
      for (const m of [
        new SystemSettings1724700000000(),
        new DividendRates1724740000000(),
        new DividendSlots1724750000000(),
        new AppendOnlyTruncateGuard1724760000000(),
        new RefundCases1724800000000(),
        new SubAccounts1724820000000(),
        new DividendSettlements1724830000000(),
      ]) {
        await m.up(qr);
      }
      await qr.release();

      await ds.query(
        `INSERT INTO regions (code, name, iana_tz) VALUES ('TW','Taiwan','Asia/Taipei') ON CONFLICT DO NOTHING`,
      );

      const redisUrl = process.env.TEST_REDIS_URL ?? process.env.REDIS_URL;
      if (redisUrl) {
        redis = new Redis(redisUrl, { lazyConnect: false, maxRetriesPerRequest: 2 });
        await redis.ping();
        const prefix = `e2e_${process.pid}_${Math.random().toString(36).slice(2, 6)}:`;
        const redisAdapter = {
          raw: redis!,
          getClient: () => redis!,
          set: (k: string, v: string, ttl?: number) =>
            ttl
              ? redis!.set(prefix + k, v, 'EX', ttl)
              : redis!.set(prefix + k, v),
          get: (k: string) => redis!.get(prefix + k),
          del: (k: string) => redis!.del(prefix + k),
          eval: (script: string, numKeys: number, ...args: string[]) =>
            redis!.eval(script, numKeys, ...args),
        };
        limiter = new RedisExportLimiter(redisAdapter as never);
      } else {
        limiter = new InMemoryExportLimiter();
      }

      events = new EventEmitter2();
      audit = new AuditLogger(
        { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never,
        new AuditLogRepository(ds.getRepository(AuditLog)),
        ds,
      );
      settings = new SettingsService(ds, audit, events);
      closureSvc = new MlmClosureService(ds.getRepository(MlmClosure));
      walletLedger = new WalletLedgerService(
        ds.getRepository(Wallet),
        ds.getRepository(WalletTransaction),
      );
      usersRepo = new UsersRepository(ds.getRepository(User));
      usersSvc = new UsersService(usersRepo);
      const regionsSvc = new RegionsService(ds.getRepository(Region));
      const redisForSub = redis
        ? {
            getClient: () => redis!,
            set: (k: string, v: string, ttl?: number) =>
              ttl ? redis!.set(k, v, 'EX', ttl) : redis!.set(k, v),
            get: (k: string) => redis!.get(k),
            del: (k: string) => redis!.del(k),
          }
        : {
            get: async () => null,
            set: async () => 'OK',
            del: async () => 1,
          };
      subAccountsCore = new SubAccountsCoreService(
        ds,
        settings,
        closureSvc,
        walletLedger,
        regionsSvc,
        audit,
        events,
        redisForSub as never,
      );

      const fxStub = {
        getLatestRates: async () => ({
          rates: { TWD: 1, USD: FX_FLOAT },
          asOf: new Date(NOW_Q4.getTime() - 86_400_000).toISOString(),
        }),
        resolveRatesAsOf: async (asOf: Date) => ({
          rates: {
            TWD: 1,
            USD: FX_FLOAT,
            CNY: 0.22,
            HKD: 0.24,
            MYR: 0.14,
            SGD: 0.042,
            VND: 780,
          },
          source: 'stub',
          asOf: asOf.toISOString(),
        }),
      };
      const financeStub = {
        getPointUsdValue: async () => PEG_FLOAT,
        getGlobalFundPercent: async () => 0.02,
      };
      const rankConfigStub = {
        getRateTable: async () => rankRateTable,
        getGlobalFundTiers: async () => [6],
        getGlobalFundPercent: async () => 0.02,
      };

      commissionLedger = new CommissionLedgerService(
        ds.getRepository(CommissionLedger),
        walletLedger,
        notify as never,
        audit,
        fxStub as never,
        financeStub as never,
      );
      referralListener = new ReferralCommissionListener(
        ds.getRepository(Order),
        ds.getRepository(User),
        usersSvc,
        commissionLedger,
        rankConfigStub as never,
        audit,
        notify as never,
        events,
      );
      refundListener = new OrderRefundCommissionListener(commissionLedger, audit);

      events.on(ORDER_SALES_ELIGIBLE_EVENT, (p: OrderSalesEligiblePayload) => {
        void referralListener.handle(p);
      });
      events.on(ORDER_REFUNDED_EVENT, (p: OrderRefundedPayload) => {
        void refundListener.handle(p);
      });

      const orderRepo = new OrderRepository(ds.getRepository(Order));
      const rmaRepo = new RmaRepository(ds.getRepository(RmaRequest));
      const historyRepo = new OrderStatusHistoryRepository(
        ds.getRepository(OrderStatusHistory),
      );
      const settlementRepo = new SellerSettlementRepository(
        ds.getRepository(SellerSettlement),
      );
      salesEligibility = new OrderSalesEligibilityService(
        ds,
        orderRepo,
        rmaRepo,
        settlementRepo,
        events,
        audit,
      );
      const recorder = new RefundCaseRecorder(audit, notify as never);
      recorder.now = () => new Date();
      const shopsStub = {
        findById: async (id: string) =>
          ds.getRepository(Shop).findOne({ where: { id } }),
        findByOwnerId: async (ownerId: string) =>
          ds.getRepository(Shop).findOne({ where: { ownerId } }),
        resolveShopForInventoryActor: async (ownerId: string) =>
          ds.getRepository(Shop).findOneOrFail({ where: { ownerId } }),
      };
      rmaSvc = new RmaService(
        ds,
        rmaRepo,
        orderRepo,
        historyRepo,
        { listForRma: async () => [] } as never,
        { findByOrderId: async () => [] } as never,
        usersSvc,
        notify as never,
        new OrderAccessService(new RbacService(), shopsStub as never),
        audit,
        shopsStub as never,
        events,
        salesEligibility,
        recorder,
      );
      refundCasesSvc = new RefundCasesService(ds, recorder, rmaSvc, settings);

      monthlyJob = new MonthlyCommissionJob(
        ds.getRepository(Order),
        ds.getRepository(User),
        ds.getRepository(MlmClosure),
        ds.getRepository(MonthlyVolumeSnapshot),
        ds.getRepository(CommissionLedger),
        ds.getRepository(SettlementBatch),
        commissionLedger,
        rankConfigStub as never,
        audit,
        notify as never,
        { get: async () => false } as never,
      );
      quarterlyJob = new QuarterlyGlobalFundJob(
        ds.getRepository(Order),
        ds.getRepository(User),
        ds.getRepository(CommissionLedger),
        ds.getRepository(SettlementBatch),
        ds.getRepository(GlobalFundSettlement),
        ds.getRepository(QuarterlyRankSnapshot),
        ds.getRepository(QuarterlyFxLock),
        commissionLedger,
        rankConfigStub as never,
        financeStub as never,
        fxStub as never,
        audit,
        notify as never,
      );
      (quarterlyJob as unknown as { now?: () => Date }).now = () => NOW_Q4;

      dividendLocks = new DividendLockService(ds);
      dividendRates = new DividendRatesService(ds, audit);
      dividendSlots = new DividendSlotsService(
        ds,
        settings,
        dividendLocks,
        audit,
      );
      dividendSlots.now = () => NOW_Q4;
      dividendReport = new DividendReportService(
        ds,
        dividendLocks,
        dividendSlots,
        dividendRates,
        settings,
      );
      dividendReport.now = () => NOW_Q4;
      dividendSettlement = new DividendSettlementService(
        ds,
        dividendReport,
        dividendLocks,
        walletLedger,
        fxStub as never,
        financeStub as never,
        notify as never,
        audit,
      );
      dividendSettlement.now = () => NOW_Q4;

      accountingExport = new AccountingExportService(ds, audit, settings, limiter);
      accountingExport.pageSize = 5;
    });

    afterAll(async () => {
      if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
      else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
      if (redis) await redis.quit().catch(() => undefined);
      await dropScratchDb(ds, 't_money_e2e');
    });

    beforeEach(async () => {
      jest.clearAllMocks();
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
      await settings.set(ADMIN_AUTH, 'maxSubAccountsPerAccount', 100, 'init');
      await settings.set(ADMIN_AUTH, 'maxSubAccountDepth', 20, 'init');
    });

    async function mkUser(opts: {
      id?: string;
      email: string;
      rank: number;
      roles: UserRole[];
      referrerId?: string | null;
    }) {
      const id = opts.id ?? randomUUID();
      await ds.getRepository(User).insert({
        id,
        email: opts.email,
        passwordHash: 'hash',
        fullName: opts.email.split('@')[0],
        roles: opts.roles,
        status: UserStatus.ACTIVE,
        mlmRank: opts.rank,
        referrerId: opts.referrerId ?? null,
        regionCode: 'TW',
      } as never);
      await walletLedger.ensureWallet(id);
      await closureSvc.syncOnRegister(id, opts.referrerId ?? null);
      return id;
    }

    async function mkDeliveredOrder(opts: {
      buyerId: string;
      shopId: string;
      subtotal: string;
      deliveredAt: Date;
    }) {
      const id = randomUUID();
      await ds.getRepository(Order).insert({
        id,
        code: `ORD-${id.slice(0, 8)}`,
        regionCode: 'TW',
        buyerId: opts.buyerId,
        shopId: opts.shopId,
        status: OrderStatus.DELIVERED,
        paymentMethod: PaymentMethod.OFF_PLATFORM,
        subtotal: opts.subtotal,
        shippingFee: '0.00',
        total: opts.subtotal,
        currency: 'TWD',
        paidAt: new Date(opts.deliveredAt.getTime() - 3600_000),
        deliveredAt: opts.deliveredAt,
        shippingAddress: {
          fullName: 'Test Buyer',
          phone: '0912345678',
          line1: 'Taipei 101',
          city: 'Taipei',
        },
      } as never);
      return id;
    }

    async function runCsv(plan: ExportPlan) {
      const { filename, chunks } = await accountingExport.open(plan, ADMIN_AUTH);
      const parts: string[] = [];
      for await (const c of chunks) parts.push(c);
      return {
        filename,
        rows: parseCsv(parts.join('')),
        summary: await accountingExport.summary(plan),
      };
    }

    it('S1-S6: full end-to-end money lifecycle, independent BigInt oracle, CSV exports & DB reconciliation', async () => {
      const reportRows: Array<{
        scenario: string;
        expected: string;
        actual: string;
        result: string;
      }> = [];

      // ── Actors & MLM tree ────────────────────────────────────────────────────────────────
      const sellerOwner = await mkUser({
        email: 'seller-owner@mq.test',
        rank: 6,
        roles: [UserRole.SELLER, UserRole.BUYER],
      });
      const shopId = randomUUID();
      await ds.getRepository(Shop).insert({
        id: shopId,
        ownerId: sellerOwner,
        name: 'MQ Flagship Shop',
        taxId: '12345678',
        countryCode: 'TW',
        documentUrl: 'https://example.com/doc.pdf',
      } as never);

      // MLM chain: rootUpline (R6) -> midUpline (R3) -> buyerMain (R1) -> subAccount (R1)
      const rootUpline = sellerOwner;
      const midUpline = await mkUser({
        email: 'mid-upline@mq.test',
        rank: 3,
        roles: [UserRole.SELLER, UserRole.BUYER],
        referrerId: rootUpline,
      });
      const buyerMain = await mkUser({
        email: 'buyer-main@mq.test',
        rank: 1,
        roles: [UserRole.SELLER, UserRole.BUYER],
        referrerId: midUpline,
      });
      // C4: Sub-account created under buyerMain (real SubAccountsCoreService + Redis)
      const subRes = await subAccountsCore.createUnder(
        buyerMain,
        { email: 'sub1@mq.test', passwordHash: 'hash', regionCode: 'TW' },
        'ADMIN',
        { id: buyerMain, email: 'buyer-main@mq.test' },
      );
      const subAccount = subRes.user.id;
      await ds.getRepository(User).update(
        { id: subAccount },
        { mlmRank: 1, roles: [UserRole.BUYER] as never },
      );

      // ── S1: Order -> Paid -> Delivered -> 7-day hold -> REFERRAL + Sub-account ───────────
      const aug10 = new Date('2026-08-10T04:00:00.000Z');
      const o1 = await mkDeliveredOrder({
        buyerId: buyerMain,
        shopId,
        subtotal: '10000.00',
        deliveredAt: aug10,
      });
      const o1b = await mkDeliveredOrder({
        buyerId: subAccount,
        shopId,
        subtotal: '5000.00',
        deliveredAt: aug10,
      });

      // Test COMMISSION_PAYOUT_HOLD = true first on o1, then release
      process.env.COMMISSION_PAYOUT_HOLD = 'true';
      expect(await salesEligibility.markEligibleIfReady(o1)).toBe(true);
      await new Promise((r) => setTimeout(r, 50));
      const o1Pending = await ds.getRepository(CommissionLedger).findOneOrFail({
        where: { idempotencyKey: `REFERRAL:${o1}` },
      });
      expect(o1Pending.status).toBe(CommissionLedgerStatus.PENDING);

      const held = await commissionLedger.pendingPayoutSummary();
      expect(held.held).toBe(true);
      expect(held.count).toBeGreaterThanOrEqual(1);
      expect(held.totalTwd).toBeGreaterThanOrEqual(Math.floor(Number(o1Pending.payoutAmount)));

      process.env.COMMISSION_PAYOUT_HOLD = 'false';
      const released = await commissionLedger.flushPendingCredits();
      expect(released.flushed).toBeGreaterThanOrEqual(1);
      expect(await commissionLedger.pendingPayoutSummary()).toEqual({ held: false, count: 0, totalTwd: 0 });

      expect(await salesEligibility.markEligibleIfReady(o1b)).toBe(true);
      await new Promise((r) => setTimeout(r, 50));

      // Oracle S1:
      // o1 (10000.00 TWD) -> midUpline (R3, 5% = 500 bps) -> 500.00 TWD -> points
      const expO1Twd = oracleReferralTwdCents(toCents('10000.00'), 500n);
      const expO1Pts = oraclePointsCents(expO1Twd);
      // o1b (5000.00 TWD, subAccount) -> buyerMain (R1 -> 0% ref rate? Let's check: R1 has 0% so 0; if buyerMain R3 -> 5%)
      // Wait: buyerMain is rank 1 (0% ref), so o1b produces 0 REFERRAL; let's verify!
      const o1Credited = await ds.getRepository(CommissionLedger).findOneOrFail({
        where: { idempotencyKey: `REFERRAL:${o1}` },
      });
      const o1Tx = await ds.getRepository(WalletTransaction).findOneOrFail({
        where: { id: o1Credited.walletTxId! },
      });
      expect(toCents(o1Credited.payoutAmount)).toBe(expO1Twd);
      expect(toCents(o1Tx.amount)).toBe(expO1Pts);
      reportRows.push({
        scenario: 'S1: Đơn + Hold 7 ngày + REFERRAL',
        expected: `${fmtCents(expO1Twd)} TWD / ${fmtCents(expO1Pts)} PTS`,
        actual: `${o1Credited.payoutAmount} TWD / ${o1Tx.amount} PTS`,
        result:
          toCents(o1Credited.payoutAmount) === expO1Twd &&
          toCents(o1Tx.amount) === expO1Pts
            ? 'PASS'
            : 'FAIL',
      });

      // ── S2: partial refunds approved before MQ-02 + refund_cases CLOSED + floor formula ─
      // Recent delivered order (2 days ago, within 7-day RMA window) so RmaService.create succeeds
      const buyer2 = await mkUser({
        email: 'buyer2@mq.test',
        rank: 1,
        roles: [UserRole.BUYER],
        referrerId: midUpline,
      });
      const recentDelivered = new Date(Date.now() - 2 * 86_400_000);
      const o2 = await mkDeliveredOrder({
        buyerId: buyer2,
        shopId,
        subtotal: '9990.00',
        deliveredAt: recentDelivered,
      });
      // Credit REFERRAL for o2 (9990.00 * 5% = 499.50 TWD)
      const o2Ledger = await commissionLedger.creditIdempotent({
        type: CommissionType.REFERRAL,
        beneficiaryUserId: midUpline,
        beneficiaryRank: 3,
        payoutAmount: 499.5,
        baseAmount: 9990,
        ratePercent: 5,
        idempotencyKey: `REFERRAL:${o2}`,
        sourceOrderId: o2,
        sourceBuyerId: buyer2,
      });
      const o2CommCents = toCents(o2Ledger.payoutAmount);
      const o2PtsCents = oraclePointsCents(o2CommCents);
      const buyer2BalBefore = (
        await ds.getRepository(Wallet).findOneOrFail({ where: { userId: buyer2 } })
      ).availableBalance;

      // Partial refund #1: 3333.33
      const rma1 = (
        await rmaSvc.create(buyer2, [UserRole.BUYER], o2, {
          reason: 'Partial defect #1',
          bankInfo: { bankName: 'Cathay', accountNumber: '111222', accountName: 'Buyer2' },
        })
      ).data;
      // a partial approved before MQ-02: the API no longer creates one, so the stored amount is rewritten
      await rmaSvc.approve(sellerOwner, [UserRole.SELLER], rma1.id, 'Approve');
      await ds.query(`UPDATE rma_requests SET refund_amount = '3333.33' WHERE id = $1`, [rma1.id]);
      await rmaSvc.markReturnShipped(buyer2, [UserRole.BUYER], rma1.id, { trackingCode: 'TRK-1' });
      await rmaSvc.markReturnReceived(sellerOwner, [UserRole.SELLER], rma1.id);
      await rmaSvc.acceptReturn(sellerOwner, [UserRole.SELLER], rma1.id);

      const case1 = await ds.getRepository(RefundCase).findOneOrFail({
        where: { sourceId: rma1.id },
      });
      await ds.query(
        `UPDATE rma_requests SET refund_proof_url = $1 WHERE id = $2`,
        ['https://example.com/proof1.jpg', rma1.id],
      );
      await refundCasesSvc.markPaid(
        { id: sellerOwner, email: 'seller-owner@mq.test', roles: [UserRole.SELLER] } as AuthUser,
        case1.id,
        { note: 'Paid partial 1' },
      );
      await refundCasesSvc.confirm(
        { id: buyer2, email: 'buyer2@mq.test', roles: [UserRole.BUYER] } as AuthUser,
        case1.id,
        { note: 'Got partial 1' },
      );
      await new Promise((r) => setTimeout(r, 50));

      const case1Done = await ds.getRepository(RefundCase).findOneOrFail({ where: { id: case1.id } });
      expect(case1Done.status).toBe(RefundCaseStatus.CLOSED);
      expect(
        (await ds.getRepository(Order).findOneOrFail({ where: { id: o2 } })).status,
      ).toBe(OrderStatus.DELIVERED);
      // Outside-system refund: buyer2 wallet unchanged
      expect(
        (await ds.getRepository(Wallet).findOneOrFail({ where: { userId: buyer2 } })).availableBalance,
      ).toBe(buyer2BalBefore);

      const expClaw1Pts = oracleCumulativeClawbackCents(
        o2PtsCents,
        toCents('3333.33'),
        toCents('9990.00'),
      );

      // Partial refund #2: 2222.22 (R_cum = 5555.55)
      const rma2 = (
        await rmaSvc.create(buyer2, [UserRole.BUYER], o2, {
          reason: 'Partial defect #2',
          bankInfo: { bankName: 'Cathay', accountNumber: '111222', accountName: 'Buyer2' },
        })
      ).data;
      // a partial approved before MQ-02: the API no longer creates one, so the stored amount is rewritten
      await rmaSvc.approve(sellerOwner, [UserRole.SELLER], rma2.id, 'Approve');
      await ds.query(`UPDATE rma_requests SET refund_amount = '2222.22' WHERE id = $1`, [rma2.id]);
      await rmaSvc.markReturnShipped(buyer2, [UserRole.BUYER], rma2.id, { trackingCode: 'TRK-2' });
      await rmaSvc.markReturnReceived(sellerOwner, [UserRole.SELLER], rma2.id);
      await rmaSvc.acceptReturn(sellerOwner, [UserRole.SELLER], rma2.id);
      const case2 = await ds.getRepository(RefundCase).findOneOrFail({
        where: { sourceId: rma2.id },
      });
      await ds.query(
        `UPDATE rma_requests SET refund_proof_url = $1 WHERE id = $2`,
        ['https://example.com/proof2.jpg', rma2.id],
      );
      await refundCasesSvc.markPaid(
        { id: sellerOwner, email: 'seller-owner@mq.test', roles: [UserRole.SELLER] } as AuthUser,
        case2.id,
        { note: 'Paid partial 2' },
      );
      await refundCasesSvc.confirm(
        { id: buyer2, email: 'buyer2@mq.test', roles: [UserRole.BUYER] } as AuthUser,
        case2.id,
        { note: 'Got partial 2' },
      );
      await new Promise((r) => setTimeout(r, 50));

      const expClaw2CumPts = oracleCumulativeClawbackCents(
        o2PtsCents,
        toCents('5555.55'),
        toCents('9990.00'),
      );
      const o2Reversals = (
        await ds.getRepository(WalletTransaction).find({
          where: { userId: midUpline },
        })
      ).filter(
        (t) =>
          (t.meta as Record<string, unknown> | null)?.reversal === true &&
          (t.meta as Record<string, unknown> | null)?.sourceOrderId === o2,
      );
      const actualO2ClawPts = o2Reversals.reduce(
        (acc, t) => acc + toCents(t.amount),
        0n,
      );
      expect(actualO2ClawPts).toBe(expClaw2CumPts);
      expect(actualO2ClawPts).toBeLessThanOrEqual(o2PtsCents);
      expect(toCents(o2Reversals[0].amount)).toBe(expClaw1Pts);
      reportRows.push({
        scenario: 'S2: Hoàn một phần x2 + refund_cases',
        expected: `Clawback ${fmtCents(expClaw2CumPts)} PTS (<= ${fmtCents(o2PtsCents)})`,
        actual: `Clawback ${fmtCents(actualO2ClawPts)} PTS, case1=${case1Done.status}`,
        result: actualO2ClawPts === expClaw2CumPts ? 'PASS' : 'FAIL',
      });

      // ── S3: Full Refund -> 100% Clawback + Non-negative Wallet Check ─────────────────────
      const fullBen = await mkUser({
        email: 'full-ben@mq.test',
        rank: 3,
        roles: [UserRole.SELLER],
      });
      const o3 = await mkDeliveredOrder({
        buyerId: buyer2,
        shopId,
        subtotal: '4000.00',
        deliveredAt: recentDelivered,
      });
      await commissionLedger.creditIdempotent({
        type: CommissionType.REFERRAL,
        beneficiaryUserId: fullBen,
        beneficiaryRank: 3,
        payoutAmount: 200,
        baseAmount: 4000,
        ratePercent: 5,
        idempotencyKey: `REFERRAL:${o3}`,
        sourceOrderId: o3,
      });
      const expO3Pts = oraclePointsCents(toCents('200.00'));
      await ds.getRepository(Order).update(
        { id: o3 },
        { status: OrderStatus.REFUNDED },
      );
      await ds.getRepository(RmaRequest).insert({
        id: randomUUID(),
        orderId: o3,
        buyerId: buyer2,
        shopId,
        status: RmaStatus.COMPLETED,
        reason: 'Full refund S3',
        bankInfo: { bankName: 'Cathay', accountNumber: '111', accountName: 'B' },
        refundAmount: '4000.00',
      } as never);
      await commissionLedger.reconcileRefundForOrder(o3);
      const fullBenWallet = await ds.getRepository(Wallet).findOneOrFail({
        where: { userId: fullBen },
      });
      const o3Orig = await ds.getRepository(CommissionLedger).findOneOrFail({
        where: { idempotencyKey: `REFERRAL:${o3}` },
      });
      expect(o3Orig.status).toBe(CommissionLedgerStatus.VOID);
      expect(toCents(fullBenWallet.availableBalance)).toBe(0n);

      // Shortfall test (MQ-04): benShortfall has spent part of the wallet before the full refund -> the wallet goes negative
      const shortBen = await mkUser({
        email: 'short-ben@mq.test',
        rank: 3,
        roles: [UserRole.SELLER],
      });
      const o3s = await mkDeliveredOrder({
        buyerId: buyer2,
        shopId,
        subtotal: '2000.00',
        deliveredAt: recentDelivered,
      });
      await commissionLedger.creditIdempotent({
        type: CommissionType.REFERRAL,
        beneficiaryUserId: shortBen,
        beneficiaryRank: 3,
        payoutAmount: 100,
        baseAmount: 2000,
        ratePercent: 5,
        idempotencyKey: `REFERRAL:${o3s}`,
        sourceOrderId: o3s,
      });
      await walletLedger.debitAvailable({
        userId: shortBen,
        amount: 2.0,
        reason: 'WITHDRAWAL' as never,
        refType: 'TEST',
        refId: o3s,
      });
      await ds.getRepository(Order).update({ id: o3s }, { status: OrderStatus.REFUNDED });
      await ds.getRepository(RmaRequest).insert({
        id: randomUUID(),
        orderId: o3s,
        buyerId: buyer2,
        shopId,
        status: RmaStatus.COMPLETED,
        reason: 'Full refund shortfall',
        bankInfo: { bankName: 'Cathay', accountNumber: '111', accountName: 'B' },
        refundAmount: '2000.00',
      } as never);
      await commissionLedger.reconcileRefundForOrder(o3s);
      const shortWallet = await ds.getRepository(Wallet).findOneOrFail({
        where: { userId: shortBen },
      });
      expect(shortWallet.availableBalance).toBe('-2.00'); // exactly what had been spent
      reportRows.push({
        scenario: 'S3: Hoàn toàn phần 100% + Ví âm khi thiếu điểm',
        expected: `VOID, 0.00 PTS (claw ${fmtCents(expO3Pts)}), short = -2.00`,
        actual: `${o3Orig.status}, ${fullBenWallet.availableBalance} PTS, short=${shortWallet.availableBalance}`,
        result:
          o3Orig.status === CommissionLedgerStatus.VOID &&
          toCents(fullBenWallet.availableBalance) === 0n &&
          shortWallet.availableBalance === '-2.00'
            ? 'PASS'
            : 'FAIL',
      });

      // ── S4: Monthly TEAM & Quarterly GLOBAL Fund (2026-08 / 2026Q3) ───────────────────────
      // In 2026Q3 (aug10): o1 (10000.00, buyerMain R1) + o1b (5000.00, subAccount R1) = 15000.00 TWD.
      // Differential rates:
      // - midUpline (R3, 5%): gets 5% on (o1 + o1b) = 15000 * 5% = 750.00 TWD
      // - rootUpline (R6, 12%): gets (12% - 5% = 7%) on (o1 + o1b) = 15000 * 7% = 1050.00 TWD
      await monthlyJob.runForMonth('2026-08');
      const teamMid = await ds.getRepository(CommissionLedger).find({
        where: { beneficiaryUserId: midUpline, type: CommissionType.TEAM },
      });
      const teamRoot = await ds.getRepository(CommissionLedger).find({
        where: { beneficiaryUserId: rootUpline, type: CommissionType.TEAM },
      });
      const sumTeamMid = teamMid.reduce((a, r) => a + toCents(r.payoutAmount), 0n);
      const sumTeamRoot = teamRoot.reduce((a, r) => a + toCents(r.payoutAmount), 0n);
      const expTeamMid = (toCents('15000.00') * 500n) / 10000n; // 750.00
      const expTeamRoot = (toCents('15000.00') * 700n) / 10000n; // 1050.00
      expect(sumTeamMid).toBe(expTeamMid);
      expect(sumTeamRoot).toBe(expTeamRoot);

      // Quarterly GLOBAL 2026Q3: GMV = 15000.00, 2% = 300.00 TWD -> rootUpline (R6)
      await quarterlyJob.ensureRankSnapshot('2026Q3'); // the 00:00 capture before the 02:00 run
      await quarterlyJob.runForQuarter('2026Q3');
      const globalRoot = await ds.getRepository(CommissionLedger).findOneOrFail({
        where: { beneficiaryUserId: rootUpline, type: CommissionType.GLOBAL },
      });
      const expGlobal = (toCents('15000.00') * 200n) / 10000n; // 300.00
      expect(toCents(globalRoot.payoutAmount)).toBe(expGlobal);
      reportRows.push({
        scenario: 'S4: TEAM tháng + GLOBAL quý (gồm sub-account)',
        expected: `TEAM=${fmtCents(expTeamMid + expTeamRoot)}, GLOBAL=${fmtCents(expGlobal)}`,
        actual: `TEAM=${fmtCents(sumTeamMid + sumTeamRoot)}, GLOBAL=${globalRoot.payoutAmount}`,
        result:
          sumTeamMid === expTeamMid &&
          sumTeamRoot === expTeamRoot &&
          toCents(globalRoot.payoutAmount) === expGlobal
            ? 'PASS'
            : 'FAIL',
      });

      // ── S5: Tax (5%) + Quarter Lock + C5 Dividend Auto-Credit + Idempotency ──────────────
      await ds.query(
        `INSERT INTO system_settings (key, value) VALUES ('taxEnabled', 'true'::jsonb), ('taxRatePercent', '5'::jsonb)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      );
      await ds.query(
        `ALTER TABLE system_settings_history DISABLE TRIGGER trg_system_settings_history_append_only`,
      );
      await ds.query(
        `INSERT INTO system_settings_history (key, old_value, new_value, reason, at)
         VALUES ('taxEnabled', 'false'::jsonb, 'true'::jsonb, 'e2e', '2026-01-01T00:00:00Z'),
                ('taxRatePercent', '0'::jsonb, '5'::jsonb, 'e2e', '2026-01-01T00:00:00Z')`,
      );
      await ds.query(
        `ALTER TABLE system_settings_history ENABLE TRIGGER trg_system_settings_history_append_only`,
      );
      await settings.set(ADMIN_AUTH, 'dividendAutoCreditEnabled', true, 'e2e');
      await settings.set(ADMIN_AUTH, 'dividendAutoCreditFromQuarter', 20261, 'e2e');
      // Grant slots to rootUpline (7) and subAccount (3) -> total 10 slots for 2026Q3
      await ds.query(
        `INSERT INTO dividend_slot_entries (user_id, quarter, slots, kind, reason, created_by)
         VALUES ($1, '2026Q3', 7, 'SET', 'e2e', $3), ($2, '2026Q3', 3, 'SET', 'e2e', $3)`,
        [rootUpline, subAccount, ADMIN_ID],
      );

      const divRes1 = await dividendSettlement.runQuarter('2026Q3');
      expect(divRes1.outcome).toBe('COMPLETED');
      // Idempotency: 2nd run does not double-credit
      const divRes2 = await dividendSettlement.runQuarter('2026Q3');
      expect(divRes2.outcome).toBe('ALREADY_COMPLETED');

      const expDiv = oracleDividendSplit(
        [toCents('10000.00'), toCents('5000.00')],
        500n,
        1000n,
        [
          { userId: rootUpline, slots: 7n },
          { userId: subAccount, slots: 3n },
        ],
      );
      const dbSettlement = (
        await ds.query(
          `SELECT pool_cents::text AS pool, remainder_cents::text AS rem FROM dividend_settlements WHERE quarter = '2026Q3'`,
        )
      )[0];
      const dbDivItems = (await ds.query(
        `SELECT user_id, amount_twd_cents::text AS cents, points::text AS pts, status FROM dividend_settlement_items WHERE quarter = '2026Q3'`,
      )) as Array<{ user_id: string; cents: string; pts: string; status: string }>;

      const sumItemsCents = dbDivItems.reduce((a, r) => a + BigInt(r.cents), 0n);
      expect(BigInt(dbSettlement.pool)).toBe(expDiv.poolCents);
      expect(BigInt(dbSettlement.rem)).toBe(expDiv.remainderCents);
      expect(sumItemsCents + BigInt(dbSettlement.rem)).toBe(BigInt(dbSettlement.pool));
      for (const it of expDiv.items) {
        const row = dbDivItems.find((r) => r.user_id === it.userId)!;
        expect(row.status).toBe('CREDITED');
        expect(BigInt(row.cents)).toBe(it.amountCents);
        expect(toCents(row.pts)).toBe(it.pointsCents);
      }
      reportRows.push({
        scenario: 'S5: Thuế 5% + Dividend C5 + Idempotency',
        expected: `Pool=${expDiv.poolCents}c, Paid=${expDiv.paidCents}c, Rem=${expDiv.remainderCents}c`,
        actual: `Pool=${dbSettlement.pool}c, Paid=${sumItemsCents}c, Rem=${dbSettlement.rem}c`,
        result:
          BigInt(dbSettlement.pool) === expDiv.poolCents &&
          sumItemsCents + BigInt(dbSettlement.rem) === BigInt(dbSettlement.pool)
            ? 'PASS'
            : 'FAIL',
      });

      // ── S6: Export all 4 CSVs + /summary + Full DB Reconciliation ────────────────────────
      // Taipei calendar day (GMT+8): the export range is read in Taipei time, a UTC date is a day behind from 00:00 to 08:00 Taipei.
      const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
      const fromDay = '2026-01-01';
      const csvRefunds = await runCsv(
        await accountingExport.refundCasesPlan(
          parseRefundCaseFilter({ from: fromDay, to: today }, { requireRange: true }),
        ),
      );
      const csvComm = await runCsv(
        accountingExport.commissionLedgerPlan(parseRange(fromDay, today), {}),
      );
      const csvWallet = await runCsv(
        accountingExport.walletTransactionsPlan(parseRange(fromDay, today), {}),
      );
      const csvDiv = await runCsv(
        accountingExport.dividendSettlementsPlan({ quarter: '2026Q3' }),
      );

      expect(csvRefunds.rows.length).toBeGreaterThan(2);
      expect(csvComm.rows.length).toBeGreaterThan(2);
      expect(csvWallet.rows.length).toBeGreaterThan(2);
      expect(csvDiv.rows.length).toBeGreaterThan(2);

      // Full DB reconciliation invariants:
      // 1. SUM(signed wallet_transactions.amount) == wallets.available_balance for every wallet
      const balMismatches = await ds.query(`
        SELECT w.user_id, w.available_balance,
               COALESCE(SUM(CASE WHEN t.direction = 'IN' THEN t.amount WHEN t.direction = 'OUT' THEN -t.amount ELSE 0 END), 0) AS tx_sum
        FROM wallets w
        LEFT JOIN wallet_transactions t ON t.user_id = w.user_id
        GROUP BY w.user_id, w.available_balance
        HAVING w.available_balance <> COALESCE(SUM(CASE WHEN t.direction = 'IN' THEN t.amount WHEN t.direction = 'OUT' THEN -t.amount ELSE 0 END), 0)
      `);
      expect(balMismatches).toEqual([]);

      // 2. MQ-04: only a commission clawback may take a wallet below zero; frozen never is
      const negWallets = await ds.query(`
        SELECT id FROM wallet_transactions WHERE frozen_after < 0 OR (direction = 'OUT' AND available_after < 0 AND meta->>'reversal' IS DISTINCT FROM 'true')
      `);
      expect(negWallets).toEqual([]);

      // 3. No duplicate ledger keys or dividend items or dividend wallet txs
      const dupLedger = await ds.query(`
        SELECT idempotency_key, COUNT(*) FROM commission_ledger GROUP BY idempotency_key HAVING COUNT(*) > 1
      `);
      const dupDivItems = await ds.query(`
        SELECT quarter, user_id, COUNT(*) FROM dividend_settlement_items GROUP BY quarter, user_id HAVING COUNT(*) > 1
      `);
      const dupDivTx = await ds.query(`
        SELECT ref_type, ref_id, user_id, COUNT(*) FROM wallet_transactions WHERE reason = 'DIVIDEND' GROUP BY ref_type, ref_id, user_id HAVING COUNT(*) > 1
      `);
      expect(dupLedger).toEqual([]);
      expect(dupDivItems).toEqual([]);
      expect(dupDivTx).toEqual([]);

      // 4. Commission ledger net points == wallet commission credits/reversals
      const [{ net_pts: commWalletNet }] = await ds.query(`
        SELECT COALESCE(SUM(CASE WHEN direction = 'IN' THEN amount ELSE -amount END), 0)::text AS net_pts
        FROM wallet_transactions
        WHERE reason IN ('REFERRAL', 'TEAM', 'GLOBAL', 'LOYALTY')
      `);
      const [{ net_pts: commLedgerNet }] = await ds.query(`
        SELECT COALESCE(SUM(
          CASE
            WHEN idempotency_key LIKE 'REVERSE:%' THEN -COALESCE((meta->>'points')::numeric, 0)
            WHEN status = 'CREDITED' THEN COALESCE((meta->>'points')::numeric, 0)
            WHEN status = 'VOID' AND wallet_tx_id IS NOT NULL THEN COALESCE((meta->>'points')::numeric, 0)
            ELSE 0
          END
        ), 0)::text AS net_pts
        FROM commission_ledger
      `);
      expect(toCents(commWalletNet)).toBe(toCents(commLedgerNet));

      reportRows.push({
        scenario: 'S6: 4 CSV Exports + Đối soát toàn DB',
        expected: `0 lệch ví, 0 âm, 0 trùng, commNet=${commLedgerNet}`,
        actual: `4 CSV OK, lệch=0, âm=0, trùng=0, walletNet=${commWalletNet}`,
        result:
          balMismatches.length === 0 &&
          negWallets.length === 0 &&
          toCents(commWalletNet) === toCents(commLedgerNet)
            ? 'PASS'
            : 'FAIL',
      });

      // Print measured table for build-report.md
      const lines = [
        'Kịch bản | Kỳ vọng (Oracle BigInt) | Thực tế (DB/API) | Kết quả',
        '---|---|---|---',
        ...reportRows.map(
          (r) => `${r.scenario} | ${r.expected} | ${r.actual} | ${r.result}`,
        ),
      ];
      // eslint-disable-next-line no-console
      console.log('\n' + lines.join('\n') + '\n');
    });
  },
);
