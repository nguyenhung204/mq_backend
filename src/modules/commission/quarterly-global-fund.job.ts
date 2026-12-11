import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import {
  CommissionLedgerStatus,
  CommissionType,
} from '../../common/constants/commission.constants';
import { FX_BASE_CURRENCY, FX_QUOTE_CURRENCIES } from '../../common/constants/currency.constants';
import { NotificationType } from '../../common/constants/notification-type';
import { OrderStatus } from '../../common/constants/order-status';
import { UserStatus } from '../../common/constants/user-status';
import { ErrorCode } from '../../common/errors/error-codes';
import {
  BatchAlreadyRunningException,
  GlobalRankSnapshotMissingException,
} from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { FinanceConfigService } from '../finance/config/finance-config.service';
import { FxService } from '../fx/fx.service';
import { MlmRankConfigService } from '../mlm/mlm-rank-config.service';
import { Order } from '../orders/entities/order.entity';
import { User } from '../users/entities/user.entity';
import { WalletNotifyService } from '../wallet/wallet-notify.service';
import { CommissionLedgerService } from './commission-ledger.service';
import { CommissionLedger } from './entities/commission-ledger.entity';
import { QuarterlyFxLock } from './entities/quarterly-fx-lock.entity';
import { QuarterlyRankSnapshot } from './entities/quarterly-rank-snapshot.entity';
import {
  GlobalFundSettlement,
  SettlementBatch,
} from './entities/settlement-batch.entity';
import type {
  GlobalFundBeneficiary,
  GlobalFundOverview,
  GlobalFundTierBreakdown,
} from './monthly-commission.job';
import { allocateEvenlyMoney, evenWholeShare, mulFloorMoney } from './money-alloc';
import {
  endOfSettlementDay,
  fxLockDateSettlement,
  isWeekendSettlement,
  listQuarterPeriodKeysSettlement,
  monthsInQuarter,
  previousCalendarDaySettlement,
  previousQuarterPeriodKey,
  isQuarterClosedSettlement,
  quarterCutoffAt,
  quarterRangeSettlement,
  SETTLEMENT_IANA_TZ,
  SETTLEMENT_TIMEZONE,
} from './settlement-time';

const FALLBACK_GLOBAL_FUND_TIERS = [5, 6, 7, 8, 9, 10];
export const QUARTERLY_GLOBAL_POLICY_KEY = 'quarterly-global-v1';

export type QuarterlyGlobalSuggestedAction =
  | 'RUN'
  | 'RE_RUN_IDEMPOTENT'
  | 'NO_VOLUME'
  | 'SKIPPED_MONTHLY_PAID'
  /** Quarter still open — wait until next quarter starts (cron / admin). */
  | 'QUARTER_OPEN';

export type QuarterlyGlobalOverviewRow = {
  periodKey: string;
  deliveredOrderCount: number;
  gmv: string;
  globalFund: GlobalFundOverview;
  credited: {
    globalCount: number;
    globalPayoutTotal: string;
  };
  suggestedAction: QuarterlyGlobalSuggestedAction;
  skippedReason: string | null;
  fxAsOf: string | null;
  /** Rank freeze used for GLOBAL eligibility (null if not captured yet). */
  rankSnapshot: {
    capturedAt: string;
    memberCount: number;
  } | null;
  /** Locked FX snapshot for the quarter (null if not captured yet). */
  fxLock: {
    periodKey: string;
    /** Exclusive end of quarter = first instant of next quarter (GMT+8). */
    quarterEnd: string;
    /** Intended FX application date (Q+1 GMT+8). */
    fxDate: string;
    baseCurrency: string;
    source: string;
    asOf: string;
    rates: Array<{ quoteCurrency: string; rate: number }>;
  } | null;
};

export type RunQuarterlyResult = {
  periodKey: string;
  timezone: typeof SETTLEMENT_TIMEZONE;
  ianaTimezone: typeof SETTLEMENT_IANA_TZ;
  policyKey: string;
  periodStart: string;
  periodEnd: string;
  batchId: string | null;
  status:
    | 'COMPLETED'
    | 'SKIPPED_ALREADY_COMPLETED'
    | 'SKIPPED_MONTHLY_PAID'
    | 'SKIPPED_NO_VOLUME'
    | 'SKIPPED_QUARTER_OPEN';
  skippedReason?: string;
};

@Injectable()
export class QuarterlyGlobalFundJob {
  private readonly logger = new Logger(QuarterlyGlobalFundJob.name);

  constructor(
    @InjectRepository(Order)
    private readonly orders: Repository<Order>,
    @InjectRepository(User)
    private readonly users: Repository<User>,
    @InjectRepository(CommissionLedger)
    private readonly ledger: Repository<CommissionLedger>,
    @InjectRepository(SettlementBatch)
    private readonly batches: Repository<SettlementBatch>,
    @InjectRepository(GlobalFundSettlement)
    private readonly globalSettlements: Repository<GlobalFundSettlement>,
    @InjectRepository(QuarterlyRankSnapshot)
    private readonly rankSnapshots: Repository<QuarterlyRankSnapshot>,
    @InjectRepository(QuarterlyFxLock)
    private readonly fxLocks: Repository<QuarterlyFxLock>,
    private readonly commissions: CommissionLedgerService,
    private readonly rankConfig: MlmRankConfigService,
    private readonly financeConfig: FinanceConfigService,
    private readonly fx: FxService,
    private readonly audit: AuditLogger,
    private readonly notify: WalletNotifyService,
  ) {}

  /** Midnight GMT+8 on 1 Jan/Apr/Jul/Oct — freeze ranks for the quarter just closed. */
  @Cron('0 0 1 1,4,7,10 *', { timeZone: SETTLEMENT_IANA_TZ })
  async captureScheduled(): Promise<void> {
    await this.ensureRankSnapshot(previousQuarterPeriodKey());
  }

  /** 02:00 GMT+8 on 1 Jan/Apr/Jul/Oct — pay GLOBAL for the quarter just closed. */
  @Cron('0 2 1 1,4,7,10 *', { timeZone: SETTLEMENT_IANA_TZ })
  async runScheduled(): Promise<void> {
    await this.runForQuarter(previousQuarterPeriodKey());
  }

  async listQuarterlyOverview(
    quartersBack = 8,
  ): Promise<QuarterlyGlobalOverviewRow[]> {
    const limit = Math.min(Math.max(quartersBack, 1), 16);
    const periodKeys = listQuarterPeriodKeysSettlement(limit);

    const gmvByKey = new Map<string, { orderCount: number; gmv: number }>();
    for (const periodKey of periodKeys) {
      const { start, end } = quarterRangeSettlement(periodKey);
      const row = await this.orders
        .createQueryBuilder('o')
        .select('COALESCE(SUM(o.subtotal),0)', 'gmv')
        .addSelect('COUNT(*)', 'orderCount')
        .where('o.sales_eligible_at IS NOT NULL')
        .andWhere('o.status != :refunded', { refunded: OrderStatus.REFUNDED })
        .andWhere('o.sales_eligible_at >= :start', { start })
        .andWhere('o.sales_eligible_at < :end', { end })
        .getRawOne<{ gmv: string; orderCount: string }>();
      gmvByKey.set(periodKey, {
        gmv: Number(row?.gmv ?? 0),
        orderCount: Number(row?.orderCount ?? 0),
      });
    }

    const allUsers = await this.users.find();
    const userById = new Map(allUsers.map((u) => [u.id, u]));
    const globalFundPercent = await this.financeConfig.getGlobalFundPercent();
    const globalFundTiers = await this.rankConfig.getGlobalFundTiers();

    const ledgerRows =
      periodKeys.length > 0
        ? await this.ledger.find({
            where: {
              periodYearMonth: In(periodKeys),
              type: CommissionType.GLOBAL,
              status: In([
                CommissionLedgerStatus.CREDITED,
                CommissionLedgerStatus.PENDING,
              ]),
            },
          })
        : [];
    const ledgerByKey = new Map<string, CommissionLedger[]>();
    for (const row of ledgerRows) {
      const key = row.periodYearMonth;
      if (!key) continue;
      const list = ledgerByKey.get(key) ?? [];
      list.push(row);
      ledgerByKey.set(key, list);
    }

    const settlements =
      periodKeys.length > 0
        ? await this.globalSettlements.find({
            where: { periodYearMonth: In(periodKeys) },
          })
        : [];
    const settlementsByKey = new Map<string, Map<number, GlobalFundSettlement>>();
    for (const s of settlements) {
      const m = settlementsByKey.get(s.periodYearMonth) ?? new Map();
      m.set(s.tier, s);
      settlementsByKey.set(s.periodYearMonth, m);
    }

    const fxByKey = new Map<string, QuarterlyFxLock>();
    if (periodKeys.length > 0) {
      const locks = await this.fxLocks.find({
        where: { periodKey: In(periodKeys) },
      });
      for (const lock of locks) fxByKey.set(lock.periodKey, lock);
    }

    const snapshots =
      periodKeys.length > 0
        ? await this.rankSnapshots.find({
            where: { periodKey: In(periodKeys) },
          })
        : [];
    const snapsByKey = new Map<string, QuarterlyRankSnapshot[]>();
    for (const s of snapshots) {
      const list = snapsByKey.get(s.periodKey) ?? [];
      list.push(s);
      snapsByKey.set(s.periodKey, list);
    }

    const out: QuarterlyGlobalOverviewRow[] = [];
    for (const periodKey of periodKeys) {
      const gmvInfo = gmvByKey.get(periodKey) ?? { gmv: 0, orderCount: 0 };
      const gmv = gmvInfo.gmv;
      const monthPaid = await this.hasMonthlyGlobalPaid(periodKey);
      const creditedRows = ledgerByKey.get(periodKey) ?? [];
      const creditedTotal = creditedRows.reduce(
        (s, r) => s + Number(r.payoutAmount),
        0,
      );
      const hasCredits = creditedRows.length > 0;
      const settlementsForKey = settlementsByKey.get(periodKey) ?? new Map();
      const hasSettlements = settlementsForKey.size > 0;

      let suggestedAction: QuarterlyGlobalSuggestedAction = 'NO_VOLUME';
      let skippedReason: string | null = null;
      if (!isQuarterClosedSettlement(periodKey)) {
        suggestedAction = 'QUARTER_OPEN';
        skippedReason =
          'Quý chưa đóng — chạy từ ngày 1 tháng đầu quý sau.';
      } else if (monthPaid) {
        suggestedAction = 'SKIPPED_MONTHLY_PAID';
        skippedReason =
          'Một tháng trong quý đã chi GLOBAL theo job tháng — Acc xử lý tay, không chạy quỹ quý.';
      } else if (gmv > 0 && !hasCredits && !hasSettlements) {
        suggestedAction = 'RUN';
      } else if (gmv > 0 && (hasCredits || hasSettlements)) {
        suggestedAction = 'RE_RUN_IDEMPOTENT';
      }

      const poolPerTier = mulFloorMoney(gmv, globalFundPercent);
      const periodSnaps = snapsByKey.get(periodKey) ?? [];
      const snapUsers = this.usersFromSnapshots(periodSnaps, userById);
      const quarterEnd = quarterCutoffAt(periodKey);
      const lockedFx = fxByKey.get(periodKey) ?? null;

      out.push({
        periodKey,
        deliveredOrderCount: gmvInfo.orderCount,
        gmv: gmv.toFixed(2),
        globalFund: this.buildGlobalFundOverview({
          poolPerTier,
          globalFundPercent,
          globalRows: creditedRows,
          users: snapUsers.length > 0 ? snapUsers : allUsers,
          userById,
          settlementsByTier: settlementsForKey,
          globalFundTiers,
        }),
        credited: {
          globalCount: creditedRows.length,
          globalPayoutTotal: creditedTotal.toFixed(2),
        },
        suggestedAction,
        skippedReason,
        fxAsOf: lockedFx?.asOf.toISOString() ?? null,
        rankSnapshot:
          periodSnaps.length > 0
            ? {
                capturedAt: periodSnaps[0].capturedAt.toISOString(),
                memberCount: periodSnaps.length,
              }
            : null,
        fxLock: lockedFx
          ? {
              periodKey: lockedFx.periodKey,
              quarterEnd: quarterEnd.toISOString(),
              fxDate: lockedFx.fxDate.toISOString(),
              baseCurrency: FX_BASE_CURRENCY,
              source: lockedFx.source,
              asOf: lockedFx.asOf.toISOString(),
              rates: Object.entries(lockedFx.rates)
                .filter(([, rate]) => typeof rate === 'number')
                .map(([quoteCurrency, rate]) => ({
                  quoteCurrency,
                  rate: Number(rate),
                }))
                .sort((a, b) => a.quoteCurrency.localeCompare(b.quoteCurrency)),
            }
          : null,
      });
    }
    return out;
  }

  /**
   * `opts.acceptCurrentRanks` (admin only, default false): for a closed quarter with no rank snapshot, capture today's
   * ranks and mark the snapshot 'captured late' in the batch meta + audit. Without it such a quarter is refused.
   */
  async runForQuarter(
    periodKey: string,
    opts: {
      acceptCurrentRanks?: boolean;
      actor?: { id: string; email?: string | null };
    } = {},
  ): Promise<RunQuarterlyResult> {
    const { start, end } = quarterRangeSettlement(periodKey);
    const periodMeta = {
      timezone: SETTLEMENT_TIMEZONE,
      ianaTimezone: SETTLEMENT_IANA_TZ,
      policyKey: QUARTERLY_GLOBAL_POLICY_KEY,
      periodStart: start.toISOString(),
      periodEnd: end.toISOString(),
    };

    this.audit.info({
      action: 'commission.quarterly_global.start',
      outcome: 'success',
      resourceType: 'period',
      resourceId: periodKey,
      meta: periodMeta,
    });

    if (!isQuarterClosedSettlement(periodKey)) {
      const skippedReason =
        'Quarter still open — run from the 1st of the next quarter.';
      this.audit.info({
        action: 'commission.quarterly_global.skip',
        outcome: 'success',
        resourceType: 'period',
        resourceId: periodKey,
        meta: { reason: 'quarter_still_open' },
      });
      return {
        periodKey,
        ...periodMeta,
        batchId: null,
        status: 'SKIPPED_QUARTER_OPEN',
        skippedReason,
      };
    }

    if (await this.hasMonthlyGlobalPaid(periodKey)) {
      const skippedReason =
        'Monthly GLOBAL already PAID in this quarter; skip quarterly run';
      this.audit.info({
        action: 'commission.quarterly_global.skip',
        outcome: 'success',
        resourceType: 'period',
        resourceId: periodKey,
        meta: { reason: 'monthly_global_already_paid' },
      });
      return {
        periodKey,
        ...periodMeta,
        batchId: null,
        status: 'SKIPPED_MONTHLY_PAID',
        skippedReason,
      };
    }

    const existing = await this.batches.findOne({
      where: {
        periodYearMonth: periodKey,
        policyKey: QUARTERLY_GLOBAL_POLICY_KEY,
      },
    });
    if (existing?.status === 'COMPLETED') {
      return {
        periodKey,
        ...periodMeta,
        batchId: existing.id,
        status: 'SKIPPED_ALREADY_COMPLETED',
      };
    }
    if (existing?.status === 'RUNNING') {
      throw new BatchAlreadyRunningException(periodKey);
    }

    // Spec 5/12: GLOBAL pays on the ranks frozen at the quarter cutoff. No snapshot (captureScheduled missed) is refused
    // before any batch or wallet write, never silently replaced by today's ranks. A quarter with no volume has nothing to
    // pay and nothing to freeze, so it still ends as SKIPPED_NO_VOLUME (as before the gate) without capturing anything.
    let noVolume = false;
    let captureLate = false;
    if ((await this.rankSnapshots.count({ where: { periodKey } })) === 0) {
      if (await this.quarterHasNoVolume(periodKey)) {
        noVolume = true;
      } else if (!opts.acceptCurrentRanks) {
        const reason = `No rank snapshot for ${periodKey}; refusing to pay GLOBAL on current ranks`;
        this.audit.error({
          action: 'commission.quarterly_global',
          outcome: 'failure',
          resourceType: 'period',
          resourceId: periodKey,
          reason,
          meta: { code: ErrorCode.GLOBAL_RANK_SNAPSHOT_MISSING },
        });
        // an alert failure must never mask the domain error
        await this.notifyStaffSafely(
          'Quarterly GLOBAL fund blocked: rank snapshot missing',
          `Period ${periodKey}: ${reason}. A Super Admin can run the quarter on the MLM page and confirm paying on current ranks.`,
          periodKey,
          'SNAPSHOT_MISSING',
        );
        throw new GlobalRankSnapshotMissingException(periodKey);
      } else {
        // nothing to freeze in a system with no users: keep the clear refusal, write no mark
        if ((await this.users.count()) === 0) {
          throw new GlobalRankSnapshotMissingException(periodKey);
        }
        // The mark goes into the batch meta, which is saved BEFORE the capture below, so a crash in between can never
        // leave an unmarked late snapshot that a later run would pay on without the flag.
        captureLate = true;
        Object.assign(periodMeta, {
          rankSnapshotCapturedLate: {
            by: opts.actor?.email ?? opts.actor?.id ?? 'unknown',
            at: new Date().toISOString(),
          },
        });
      }
    }

    let batch = existing;
    if (!batch) {
      try {
        batch = await this.batches.save(
          this.batches.create({
            periodYearMonth: periodKey,
            policyKey: QUARTERLY_GLOBAL_POLICY_KEY,
            status: 'RUNNING',
            lockedAt: new Date(),
            meta: { ...periodMeta },
          }),
        );
      } catch (err) {
        // a concurrent run inserted the batch first (unique period + policy): read it back and answer like the existing-batch branches
        const src = (err as { driverError?: { code?: string }; code?: string } | null) ?? {};
        if ((src.driverError?.code ?? src.code) !== '23505') throw err;
        const winner = await this.batches.findOne({
          where: { periodYearMonth: periodKey, policyKey: QUARTERLY_GLOBAL_POLICY_KEY },
        });
        if (!winner) throw err;
        if (winner.status === 'COMPLETED') {
          return { periodKey, ...periodMeta, batchId: winner.id, status: 'SKIPPED_ALREADY_COMPLETED' };
        }
        throw new BatchAlreadyRunningException(periodKey);
      }
    }
    if (existing) {
      existing.status = 'RUNNING';
      existing.lockedAt = new Date();
      existing.meta = { ...(existing.meta ?? {}), ...periodMeta };
      await this.batches.save(existing);
    }

    try {
      if (captureLate) {
        await this.ensureRankSnapshot(periodKey);
        const capturedLate = (periodMeta as Record<string, unknown>).rankSnapshotCapturedLate;
        this.audit.warn({
          action: 'commission.quarterly_global.rank_snapshot_captured_late',
          outcome: 'success',
          resourceType: 'period',
          resourceId: periodKey,
          actorId: opts.actor?.id,
          actorEmail: opts.actor?.email ?? undefined,
          meta: capturedLate as Record<string, unknown>,
        });
        await this.notifyStaffSafely(
          'Quarterly GLOBAL fund: rank snapshot captured late',
          `Period ${periodKey}: ranks were captured late (current ranks) by ${opts.actor?.email ?? opts.actor?.id ?? 'unknown'}; GLOBAL pays on them.`,
          periodKey,
          'CAPTURED_LATE',
        );
      }
      const fxLock = noVolume ? null : await this.ensureFxLock(periodKey);
      const paid = fxLock ? await this.payGlobalFunds(periodKey, fxLock) : false;
      if (!paid) {
        batch.status = 'COMPLETED';
        batch.meta = {
          ...(batch.meta ?? {}),
          ...periodMeta,
          completedAt: new Date().toISOString(),
          skipped: 'no_volume',
        };
        await this.batches.save(batch);
        return {
          periodKey,
          ...periodMeta,
          batchId: batch.id,
          status: 'SKIPPED_NO_VOLUME',
        };
      }
      batch.status = 'COMPLETED';
      batch.meta = {
        ...(batch.meta ?? {}),
        ...periodMeta,
        completedAt: new Date().toISOString(),
        fxAsOf: fxLock?.asOf.toISOString(),
      };
      await this.batches.save(batch);
      this.audit.info({
        action: 'commission.quarterly_global.complete',
        outcome: 'success',
        resourceType: 'period',
        resourceId: periodKey,
        meta: { batchId: batch.id, ...periodMeta },
      });
      return {
        periodKey,
        ...periodMeta,
        batchId: batch.id,
        status: 'COMPLETED',
      };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      batch.status = 'FAILED';
      batch.meta = { ...(batch.meta ?? {}), ...periodMeta, error: reason };
      await this.batches.save(batch);
      this.audit.error({
        action: 'commission.quarterly_global',
        outcome: 'failure',
        resourceType: 'period',
        resourceId: periodKey,
        reason,
      });
      // an alert failure must never mask the original error
      await this.notifyStaffSafely('Quarterly GLOBAL fund job failed', `Period ${periodKey}: ${reason}`, periodKey, 'FAILED');
      throw err;
    }
  }

  async ensureRankSnapshot(periodKey: string): Promise<QuarterlyRankSnapshot[]> {
    const existing = await this.rankSnapshots.find({ where: { periodKey } });
    if (existing.length > 0) return existing;

    const cutoff = quarterCutoffAt(periodKey);
    const users = await this.users.find();
    const rows = users.map((u) =>
      this.rankSnapshots.create({
        periodKey,
        userId: u.id,
        mlmRank: u.mlmRank,
        accountStatus: u.status,
        // C3a: the user's chosen region at capture time (written only, not used to split funds yet)
        regionCode: u.regionCode,
        capturedAt: cutoff,
      }),
    );
    if (rows.length === 0) return [];
    try {
      return await this.rankSnapshots.save(rows);
    } catch (err) {
      // another run (cron vs admin) captured first: its snapshot is the one, read it back instead of failing
      const src = (err as { driverError?: { code?: string }; code?: string } | null) ?? {};
      if ((src.driverError?.code ?? src.code) !== '23505') throw err;
      const winner = await this.rankSnapshots.find({ where: { periodKey } });
      if (winner.length === 0) throw err;
      return winner;
    }
  }

  /** Read-only: true when the closed quarter has no eligible GMV (the same predicate payGlobalFunds sums). */
  private async quarterHasNoVolume(periodKey: string): Promise<boolean> {
    const { start, end } = quarterRangeSettlement(periodKey);
    const row = await this.orders
      .createQueryBuilder('o')
      .select('COALESCE(SUM(o.subtotal),0)', 'gmv')
      .where('o.sales_eligible_at IS NOT NULL')
      .andWhere('o.status != :refunded', { refunded: OrderStatus.REFUNDED })
      .andWhere('o.sales_eligible_at >= :start', { start })
      .andWhere('o.sales_eligible_at < :end', { end })
      .getRawOne<{ gmv: string }>();
    return !(Number(row?.gmv ?? 0) > 0);
  }

  private async notifyStaffSafely(
    title: string,
    body: string,
    periodKey: string,
    kind: 'SNAPSHOT_MISSING' | 'CAPTURED_LATE' | 'FAILED',
  ): Promise<void> {
    try {
      await this.notify.toPayoutStaff(title, body, NotificationType.COMMISSION_JOB_FAILED, { periodKey, kind });
    } catch (err) {
      this.logger.warn(
        `staff alert for ${periodKey} not sent: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async ensureFxLock(periodKey: string): Promise<QuarterlyFxLock> {
    const existing = await this.fxLocks.findOne({ where: { periodKey } });
    if (existing) return existing;

    const intended = fxLockDateSettlement(periodKey);
    let day = intended;
    let resolved: Awaited<ReturnType<FxService['resolveRatesAsOf']>> | null =
      null;

    for (let i = 0; i < 14; i++) {
      while (isWeekendSettlement(day)) {
        day = previousCalendarDaySettlement(day);
      }
      const asOf = endOfSettlementDay(day);
      const view = await this.fx.resolveRatesAsOf(asOf);
      const complete = FX_QUOTE_CURRENCIES.every((q) => view.rates[q] != null);
      if (complete) {
        resolved = view;
        break;
      }
      day = previousCalendarDaySettlement(day);
    }

    if (!resolved) {
      resolved = await this.fx.getLatestRates();
    }

    const lock = this.fxLocks.create({
      periodKey,
      fxDate: intended,
      asOf: new Date(resolved.asOf),
      source: resolved.source,
      rates: resolved.rates,
    });
    return this.fxLocks.save(lock);
  }

  /**
   * @returns false when GMV is 0 (nothing to settle).
   */
  async payGlobalFunds(
    periodKey: string,
    fxLock?: QuarterlyFxLock | null,
  ): Promise<boolean> {
    // Never captures: a missing snapshot stops the payout (runForQuarter normally refuses earlier); checked before the base snapshot so a refusal writes nothing.
    const snapshots = await this.rankSnapshots.find({ where: { periodKey } });
    if (snapshots.length === 0) throw new GlobalRankSnapshotMissingException(periodKey);
    const { start, end } = quarterRangeSettlement(periodKey);
    const baseAt = new Date(); // instant the GMV base is read (kept in meta for rows without a run id)
    const gmvQuery = (orders: Repository<Order>) =>
      orders
        .createQueryBuilder('o')
        .select('COALESCE(SUM(o.subtotal),0)', 'gmv')
        .where('o.sales_eligible_at IS NOT NULL')
        .andWhere('o.status != :refunded', { refunded: OrderStatus.REFUNDED })
        .andWhere('o.sales_eligible_at >= :start', { start })
        .andWhere('o.sales_eligible_at < :end', { end })
        .getRawOne<{ gmv: string }>();
    // GMV = the sum of the stored inclusion snapshot, taken in the same transaction: the stored set IS the base (one
    // predicate, one place). The snapshot is only taken when some tier will still create rows, so a re-run of a settled
    // quarter leaves no unreferenced run. Any failure is logged + audited and stops the payout.
    let baseRunId: string | null = null;
    let row: { gmv: string } | undefined;
    const manager = this.orders.manager;
    const started = await this.startedBase(periodKey);
    if (started) {
      row = { gmv: String(started.gmv) };
      baseRunId = started.baseRunId;
    } else if (manager?.transaction && (await this.anyTierPending(periodKey))) {
      try {
        const out = await manager.transaction('REPEATABLE READ', async (em) => {
          const runId = randomUUID();
          await em.query(
            `INSERT INTO commission_base_orders (run_id, order_id, period_kind, period_key, subtotal_cents)
             SELECT $1, o.id, 'QUARTER', $2, ROUND(o.subtotal * 100)::bigint FROM orders o
              WHERE o.sales_eligible_at IS NOT NULL AND o.status <> $3 AND o.sales_eligible_at >= $4 AND o.sales_eligible_at < $5`,
            [runId, periodKey, OrderStatus.REFUNDED, start, end],
          );
          const r = (await em.query(
            `SELECT (COALESCE(SUM(subtotal_cents), 0) / 100.0)::text AS gmv FROM commission_base_orders WHERE run_id = $1`,
            [runId],
          )) as Array<{ gmv: string }>;
          return { gmv: r[0]?.gmv ?? '0', runId };
        });
        row = { gmv: out.gmv };
        baseRunId = out.runId;
      } catch (err) {
        this.baseSnapshotFailed(periodKey, err);
      }
    }
    if (!row) row = await gmvQuery(this.orders);
    const gmv = Number(row?.gmv ?? 0);
    if (gmv <= 0) return false;

    const globalFundPercent = await this.financeConfig.getGlobalFundPercent();
    const fundAmount = started?.fundAmount ?? mulFloorMoney(gmv, globalFundPercent);
    const lock = fxLock ?? (await this.ensureFxLock(periodKey));

    const globalFundTiers =
      (await this.rankConfig.getGlobalFundTiers()) ?? FALLBACK_GLOBAL_FUND_TIERS;
    if (globalFundTiers.length === 0) return true;

    for (const tier of globalFundTiers) {
      const existingSettle = await this.globalSettlements.findOne({
        where: { periodYearMonth: periodKey, tier },
      });
      if (existingSettle) continue;

      const eligible = snapshots
        .filter(
          (s) =>
            s.accountStatus === UserStatus.ACTIVE && s.mlmRank >= tier,
        )
        .sort((a, b) => a.userId.localeCompare(b.userId));

      const commonSettle = {
        periodYearMonth: periodKey,
        periodKey,
        periodStart: start,
        periodEnd: end,
        gmvTwd: gmv.toFixed(2),
        fxAsOf: lock.asOf,
        tier,
        poolAmount: fundAmount.toFixed(2),
      };

      if (eligible.length === 0) {
        await this.globalSettlements.save(
          this.globalSettlements.create({
            ...commonSettle,
            status: 'COMPANY_KEPT',
            paidTotal: '0.00',
            eligibleCount: 0,
            reason: 'no_eligible_members',
          }),
        );
        continue;
      }

      // formula shares sum to the pool; everybody is PAID the same whole amount and the rest is the rounding difference
      const shares = allocateEvenlyMoney(fundAmount, eligible.length);
      const payableTwd = evenWholeShare(fundAmount, eligible.length);
      let paidTotal = 0;
      for (let i = 0; i < eligible.length; i++) {
        const snap = eligible[i];
        const share = shares[i];
        if (share <= 0) continue;
        const row = await this.commissions.creditIdempotent({
          type: CommissionType.GLOBAL,
          beneficiaryUserId: snap.userId,
          beneficiaryRank: snap.mlmRank,
          payoutAmount: share,
          payableTwd,
          baseAmount: fundAmount,
          ratePercent: globalFundPercent * 100,
          idempotencyKey: `GLOBAL:${periodKey}:${tier}:${snap.userId}`,
          periodYearMonth: periodKey,
          meta: {
            tier,
            gmv,
            fundAmount,
            eligible: eligible.length,
            rankSnapshot: snap.mlmRank,
            periodKey,
            fxAsOf: lock.asOf.toISOString(),
            baseAt: baseAt.toISOString(),
            ...(baseRunId ? { baseRunId } : {}),
          },
        });
        paidTotal += Number(row.payoutAmount);
      }

      await this.globalSettlements.save(
        this.globalSettlements.create({
          ...commonSettle,
          status: 'PAID',
          paidTotal: paidTotal.toFixed(2),
          eligibleCount: eligible.length,
          reason: null,
        }),
      );
    }
    return true;
  }

  /**
   * An earlier attempt that already paid somebody is FINISHED on its own numbers (client rule 41: what is left is still
   * computed on the sales of the first run), so nobody gets a different share and the total stays the pool.
   */
  private async startedBase(
    periodKey: string,
  ): Promise<{ gmv: number; fundAmount: number; baseRunId: string | null } | null> {
    const line = (await this.ledger.find({ where: { type: CommissionType.GLOBAL, periodYearMonth: periodKey } })).find(
      (r) => r.meta?.reversal !== true && Number(r.meta?.gmv) > 0 && Number(r.meta?.fundAmount) > 0,
    );
    if (!line) return null;
    const runId = line.meta?.baseRunId;
    return {
      gmv: Number(line.meta?.gmv),
      fundAmount: Number(line.meta?.fundAmount),
      baseRunId: typeof runId === 'string' ? runId : null,
    };
  }

  /** True when at least one tier of the quarter has no settlement yet (a row may still be created). */
  private async anyTierPending(periodKey: string): Promise<boolean> {
    const tiers = (await this.rankConfig.getGlobalFundTiers()) ?? FALLBACK_GLOBAL_FUND_TIERS;
    if (tiers.length === 0) return false;
    for (const tier of tiers) {
      const existing = await this.globalSettlements.findOne({ where: { periodYearMonth: periodKey, tier } });
      if (!existing) return true;
    }
    return false;
  }

  /** The base snapshot could not be stored: stop before anything is paid (see MonthlyCommissionJob.baseSnapshotFailed). */
  private baseSnapshotFailed(periodKey: string, err: unknown): never {
    const reason = err instanceof Error ? err.message : String(err);
    new Logger(QuarterlyGlobalFundJob.name).warn(
      `base snapshot of ${periodKey} not stored, nothing paid: ${reason}`,
    );
    this.audit.error({
      action: 'commission.base_snapshot.failed',
      outcome: 'failure',
      resourceType: 'period',
      resourceId: periodKey,
      reason,
      meta: { kind: 'QUARTER' },
    });
    throw err;
  }

  async hasMonthlyGlobalPaid(periodKey: string): Promise<boolean> {
    const months = monthsInQuarter(periodKey);
    const found = await this.globalSettlements.find({
      where: { periodYearMonth: In(months), status: 'PAID' },
    });
    return found.length > 0;
  }

  private usersFromSnapshots(
    snaps: QuarterlyRankSnapshot[],
    userById: Map<string, User>,
  ): User[] {
    return snaps.map((s) => {
      const live = userById.get(s.userId);
      return {
        ...(live ?? { id: s.userId, email: '', fullName: null }),
        id: s.userId,
        mlmRank: s.mlmRank,
        status: s.accountStatus,
      } as User;
    });
  }

  private buildGlobalFundOverview(input: {
    poolPerTier: number;
    globalFundPercent: number;
    globalRows: CommissionLedger[];
    users: User[];
    userById: Map<string, User>;
    settlementsByTier: Map<number, GlobalFundSettlement>;
    globalFundTiers?: number[];
  }): GlobalFundOverview {
    const pool = input.poolPerTier;
    const byTier = new Map<number, CommissionLedger[]>();
    const unscopedRows: CommissionLedger[] = [];

    for (const row of input.globalRows) {
      const tierRaw = row.meta?.tier;
      const tier =
        typeof tierRaw === 'number'
          ? tierRaw
          : typeof tierRaw === 'string'
            ? Number(tierRaw)
            : NaN;
      if (!Number.isFinite(tier)) {
        unscopedRows.push(row);
        continue;
      }
      const list = byTier.get(tier) ?? [];
      list.push(row);
      byTier.set(tier, list);
    }

    const statusByUserId = new Map(
      input.users.map((u) => [u.id, u.status as string | undefined]),
    );

    const toBeneficiary = (row: CommissionLedger): GlobalFundBeneficiary => {
      const u = input.userById.get(row.beneficiaryUserId);
      return {
        userId: row.beneficiaryUserId,
        email: u?.email ?? '',
        fullName: u?.fullName ?? null,
        mlmRank: row.beneficiaryRank,
        payoutAmount: Number(row.payoutAmount).toFixed(2),
        accountStatus:
          statusByUserId.get(row.beneficiaryUserId) ?? u?.status ?? null,
      };
    };

    const tiers: GlobalFundTierBreakdown[] = (
      input.globalFundTiers ?? FALLBACK_GLOBAL_FUND_TIERS
    ).map((tier) => {
      const rows = byTier.get(tier) ?? [];
      const settlement = input.settlementsByTier.get(tier);
      // same userId order as the payout, so each preview line equals what that member is paid
      const currentEligible = input.users
        .filter((u) => u.mlmRank >= tier && u.status === UserStatus.ACTIVE)
        .sort((a, b) => a.id.localeCompare(b.id));

      if (settlement?.status === 'COMPANY_KEPT') {
        return {
          tier,
          status: 'COMPANY_KEPT' as const,
          eligibleCount: settlement.eligibleCount ?? 0,
          paidTotal: settlement.paidTotal ?? '0.00',
          companyKept: settlement.poolAmount ?? pool.toFixed(2),
          beneficiaries: [],
        };
      }

      if (rows.length > 0 || settlement?.status === 'PAID') {
        const beneficiaries = rows.map(toBeneficiary);
        const paidTotal =
          settlement?.paidTotal ??
          rows.reduce((s, r) => s + Number(r.payoutAmount), 0).toFixed(2);
        return {
          tier,
          status: 'PAID' as const,
          eligibleCount:
            settlement?.eligibleCount ??
            (typeof rows[0]?.meta?.eligible === 'number'
              ? rows[0].meta.eligible
              : beneficiaries.length),
          paidTotal:
            typeof paidTotal === 'string'
              ? paidTotal
              : Number(paidTotal).toFixed(2),
          companyKept: '0.00',
          beneficiaries,
        };
      }

      // the same whole share as the payout
      const share = evenWholeShare(pool, currentEligible.length);
      return {
        tier,
        status: 'PENDING' as const,
        eligibleCount: currentEligible.length,
        paidTotal: '0.00',
        companyKept: '0.00',
        beneficiaries: currentEligible.map((u) => ({
          userId: u.id,
          email: u.email,
          fullName: u.fullName,
          mlmRank: u.mlmRank,
          payoutAmount: share.toFixed(2),
          accountStatus: u.status ?? null,
        })),
      };
    });

    const unscopedBeneficiaries = unscopedRows.map(toBeneficiary);
    const unscopedPaidTotal = unscopedRows.reduce(
      (s, r) => s + Number(r.payoutAmount),
      0,
    );
    const totalPaidToUsers =
      tiers.reduce((s, t) => s + Number(t.paidTotal), 0) + unscopedPaidTotal;
    const totalCompanyKept = tiers.reduce((s, t) => s + Number(t.companyKept), 0);

    return {
      percent: input.globalFundPercent * 100,
      poolPerTier: pool.toFixed(2),
      tiers,
      unscopedPaid: {
        paidTotal: unscopedPaidTotal.toFixed(2),
        beneficiaries: unscopedBeneficiaries,
      },
      totalPaidToUsers: totalPaidToUsers.toFixed(2),
      totalCompanyKept: totalCompanyKept.toFixed(2),
      note: 'Mỗi quỹ = GMV quý × % (Finance config). Stack rank ≥ tier. COMPANY_KEPT khi không có thành viên ACTIVE đủ cấp tại snapshot cuối quý.',
    };
  }
}
