import { Logger, Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  CommissionLedgerStatus,
  CommissionType,
  LOYALTY_BONUS_TWD,
  LOYALTY_MONTHLY_THRESHOLD_TWD,
  LOYALTY_MONTHS_REQUIRED,
} from '../../common/constants/commission.constants';
import { NotificationType } from '../../common/constants/notification-type';
import { OrderStatus } from '../../common/constants/order-status';
import { BatchAlreadyRunningException } from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MlmClosure } from '../mlm/entities/mlm-closure.entity';
import { MlmRankConfigService } from '../mlm/mlm-rank-config.service';
import { Order } from '../orders/entities/order.entity';
import { SettingsService } from '../settings/settings.service';
import { User } from '../users/entities/user.entity';
import { WalletNotifyService } from '../wallet/wallet-notify.service';
import { CommissionLedgerService } from './commission-ledger.service';
import { LATE_ORDER_AUDIT_ACTION } from './commission-late-orders.service';
import { wholeSharesOfSum } from './money-alloc';
import { calcDifferential } from './differential.engine';
import { CommissionLedger } from './entities/commission-ledger.entity';
import { recordBaseOrders } from './base-orders';
import {
  loyaltyChain,
  loyaltyQualifyingOrders,
  loyaltyStartMonth,
  nextYearMonth,
  QualifyingOrder,
} from './loyalty-bonus';
import { MonthlyVolumeSnapshot } from './entities/monthly-volume-snapshot.entity';
import { SettlementBatch } from './entities/settlement-batch.entity';
import {
  monthRangeSettlement,
  previousYearMonthSettlement,
  SETTLEMENT_IANA_TZ,
  SETTLEMENT_TIMEZONE,
} from './settlement-time';

// ── Shared GLOBAL overview types (settled by QuarterlyGlobalFundJob) ───────────

export type GlobalFundBeneficiary = {
  userId: string;
  email: string;
  fullName: string | null;
  mlmRank: number;
  payoutAmount: string;
  /** Account status at rank snapshot (or live if no snapshot yet). */
  accountStatus?: string | null;
};

export type GlobalFundTierBreakdown = {
  tier: number;
  /** PAID = credited; COMPANY_KEPT = no eligible users; PENDING = batch not yet run */
  status: 'PAID' | 'COMPANY_KEPT' | 'PENDING';
  eligibleCount: number;
  paidTotal: string;
  companyKept: string;
  beneficiaries: GlobalFundBeneficiary[];
};

export type GlobalFundOverview = {
  /** Percent of GMV allocated per tier (e.g. 2) */
  percent: number;
  poolPerTier: string;
  tiers: GlobalFundTierBreakdown[];
  /** Credits not tied to a tier (e.g. seed data) */
  unscopedPaid: {
    paidTotal: string;
    beneficiaries: GlobalFundBeneficiary[];
  };
  totalPaidToUsers: string;
  totalCompanyKept: string;
  note: string;
};

const EMPTY_GLOBAL_FUND: GlobalFundOverview = {
  percent: 0,
  poolPerTier: '0.00',
  tiers: [],
  unscopedPaid: { paidTotal: '0.00', beneficiaries: [] },
  totalPaidToUsers: '0.00',
  totalCompanyKept: '0.00',
  note: 'GLOBAL settles by calendar quarter (GMT+8); see quarterly-overview.',
};

export type MonthlyCommissionOverviewRow = {
  yearMonth: string;
  deliveredOrderCount: number;
  gmv: string;
  /** @deprecated GLOBAL is quarterly — always 0 on monthly overview */
  globalFundEstimate: string;
  /** @deprecated GLOBAL is quarterly — empty stub for API compat */
  globalFund: GlobalFundOverview;
  hasDeliveredVolume: boolean;
  credited: {
    teamCount: number;
    teamPayoutTotal: string;
    /** Always 0 — GLOBAL is quarterly */
    globalCount: number;
    globalPayoutTotal: string;
    loyaltyCount: number;
    loyaltyPayoutTotal: string;
  };
  /**
   * PENDING (held by COMMISSION_PAYOUT_HOLD) TEAM + LOYALTY ledger rows of the
   * period, counted separately from `credited` (M4). Sum in TWD.
   */
  pendingAmount: string;
  pending: {
    teamCount: number;
    teamPayoutTotal: string;
    loyaltyCount: number;
    loyaltyPayoutTotal: string;
  };
  /** Hint for admin UI: which months are worth calling run-monthly. */
  suggestedAction: 'RUN' | 'RE_RUN_IDEMPOTENT' | 'NO_VOLUME';
};

// ─────────────────────────────────────────────────────────────────────────────

const SETTLEMENT_POLICY_KEY = 'monthly-commission-v1';

export type RunMonthlyResult = {
  yearMonth: string;
  timezone: typeof SETTLEMENT_TIMEZONE;
  ianaTimezone: typeof SETTLEMENT_IANA_TZ;
  policyKey: string;
  periodStart: string;
  periodEnd: string;
  batchId: string | null;
  status: 'COMPLETED' | 'SKIPPED_ALREADY_COMPLETED';
};

/** Re-export for callers that imported SETTLEMENT_TIMEZONE from this module. */
export { SETTLEMENT_TIMEZONE, SETTLEMENT_IANA_TZ };

@Injectable()
export class MonthlyCommissionJob {
  constructor(
    @InjectRepository(Order)
    private readonly orders: Repository<Order>,
    @InjectRepository(User)
    private readonly users: Repository<User>,
    @InjectRepository(MlmClosure)
    private readonly closure: Repository<MlmClosure>,
    @InjectRepository(MonthlyVolumeSnapshot)
    private readonly snapshots: Repository<MonthlyVolumeSnapshot>,
    @InjectRepository(CommissionLedger)
    private readonly ledger: Repository<CommissionLedger>,
    @InjectRepository(SettlementBatch)
    private readonly batches: Repository<SettlementBatch>,
    private readonly commissions: CommissionLedgerService,
    private readonly rankConfig: MlmRankConfigService,
    private readonly audit: AuditLogger,
    private readonly notify: WalletNotifyService,
    private readonly settings: SettingsService,
  ) {}

  // ── Cron ─────────────────────────────────────────────────────────────────────

  /** 02:00 GMT+8 on the 1st — settle previous settlement calendar month. */
  @Cron('0 2 1 * *', { timeZone: SETTLEMENT_IANA_TZ })
  async runScheduled(): Promise<void> {
    await this.runForMonth(previousYearMonthSettlement());
  }

  // ── Admin overview ────────────────────────────────────────────────────────────

  /**
   * Sales-eligible GMV by GMT+8 calendar month (sales_eligible_at) + TEAM ledger totals.
   * GLOBAL is quarterly — see QuarterlyGlobalFundJob.listQuarterlyOverview.
   */
  async listMonthlyOverview(
    monthsBack = 12,
  ): Promise<MonthlyCommissionOverviewRow[]> {
    const limit = Math.min(Math.max(monthsBack, 1), 36);

    const gmvRows = await this.orders
      .createQueryBuilder('o')
      .select(
        `to_char(date_trunc('month', o.sales_eligible_at AT TIME ZONE '${SETTLEMENT_IANA_TZ}'), 'YYYY-MM')`,
        'yearMonth',
      )
      .addSelect('COUNT(*)', 'orderCount')
      .addSelect('COALESCE(SUM(o.subtotal), 0)', 'gmv')
      .where('o.sales_eligible_at IS NOT NULL')
      .andWhere('o.status != :refunded', { refunded: OrderStatus.REFUNDED })
      .groupBy(
        `to_char(date_trunc('month', o.sales_eligible_at AT TIME ZONE '${SETTLEMENT_IANA_TZ}'), 'YYYY-MM')`,
      )
      .orderBy('"yearMonth"', 'DESC')
      .limit(limit)
      .getRawMany<{ yearMonth: string; orderCount: string; gmv: string }>();

    const yearMonths = gmvRows.map((r) => r.yearMonth).filter(Boolean);
    type MonthTotals = {
      teamCount: number;
      teamPayout: number;
      loyaltyCount: number;
      loyaltyPayout: number;
    };
    const creditedByMonth = new Map<string, MonthTotals>();
    const pendingByMonth = new Map<string, MonthTotals>();

    // MQ-08: while the bonus is off, rows of the old (removed) rule stay hidden
    const loyaltyOn = await this.settings.get<boolean>('loyaltyBonusEnabled');
    if (yearMonths.length > 0) {
      const ledgerRows = await this.ledger
        .createQueryBuilder('c')
        .select('c.period_year_month', 'yearMonth')
        .addSelect('c.type', 'type')
        .addSelect('c.status', 'status')
        .addSelect('COUNT(*)', 'cnt')
        .addSelect('COALESCE(SUM(c.payout_amount), 0)', 'payout')
        .where('c.period_year_month IN (:...yms)', { yms: yearMonths })
        .andWhere('c.status IN (:...statuses)', {
          statuses: [
            CommissionLedgerStatus.CREDITED,
            CommissionLedgerStatus.PENDING,
          ],
        })
        .andWhere('c.type IN (:...types)', {
          types: [CommissionType.TEAM, CommissionType.LOYALTY],
        })
        .andWhere(`(c.type <> 'LOYALTY' OR :loyaltyOn = true OR c.meta->'chainMonths' IS NOT NULL)`, { loyaltyOn })
        .groupBy('c.period_year_month')
        .addGroupBy('c.type')
        .addGroupBy('c.status')
        .getRawMany<{
          yearMonth: string;
          type: CommissionType;
          status: CommissionLedgerStatus;
          cnt: string;
          payout: string;
        }>();

      for (const row of ledgerRows) {
        const target =
          row.status === CommissionLedgerStatus.PENDING
            ? pendingByMonth
            : creditedByMonth;
        const cur = target.get(row.yearMonth) ?? {
          teamCount: 0,
          teamPayout: 0,
          loyaltyCount: 0,
          loyaltyPayout: 0,
        };
        const cnt = Number(row.cnt);
        const payout = Number(row.payout);
        if (row.type === CommissionType.TEAM) {
          cur.teamCount = cnt;
          cur.teamPayout = payout;
        } else if (row.type === CommissionType.LOYALTY) {
          cur.loyaltyCount = cnt;
          cur.loyaltyPayout = payout;
        }
        target.set(row.yearMonth, cur);
      }
    }

    return gmvRows.map((r) => {
      const gmv = Number(r.gmv);
      const credited = creditedByMonth.get(r.yearMonth);
      const pending = pendingByMonth.get(r.yearMonth);
      const hasVolume = gmv > 0;
      // Held (PENDING) rows also prove the batch already ran for this month.
      const hasMonthlyCredits = Boolean(
        (credited && (credited.teamCount > 0 || credited.loyaltyCount > 0)) ||
          (pending && (pending.teamCount > 0 || pending.loyaltyCount > 0)),
      );

      let suggestedAction: MonthlyCommissionOverviewRow['suggestedAction'] =
        'NO_VOLUME';
      if (hasVolume && !hasMonthlyCredits) suggestedAction = 'RUN';
      else if (hasVolume && hasMonthlyCredits) suggestedAction = 'RE_RUN_IDEMPOTENT';

      return {
        yearMonth: r.yearMonth,
        deliveredOrderCount: Number(r.orderCount),
        gmv: gmv.toFixed(2),
        globalFundEstimate: '0.00',
        globalFund: EMPTY_GLOBAL_FUND,
        hasDeliveredVolume: hasVolume,
        credited: {
          teamCount: credited?.teamCount ?? 0,
          teamPayoutTotal: (credited?.teamPayout ?? 0).toFixed(2),
          globalCount: 0,
          globalPayoutTotal: '0.00',
          loyaltyCount: credited?.loyaltyCount ?? 0,
          loyaltyPayoutTotal: (credited?.loyaltyPayout ?? 0).toFixed(2),
        },
        pendingAmount: ((pending?.teamPayout ?? 0) + (pending?.loyaltyPayout ?? 0)).toFixed(2),
        pending: {
          teamCount: pending?.teamCount ?? 0,
          teamPayoutTotal: (pending?.teamPayout ?? 0).toFixed(2),
          loyaltyCount: pending?.loyaltyCount ?? 0,
          loyaltyPayoutTotal: (pending?.loyaltyPayout ?? 0).toFixed(2),
        },
        suggestedAction,
      };
    });
  }

  // ── Settlement ────────────────────────────────────────────────────────────────

  async runForMonth(yearMonth: string): Promise<RunMonthlyResult> {
    const { start, end } = monthRangeSettlement(yearMonth);
    const periodMeta = {
      timezone: SETTLEMENT_TIMEZONE,
      ianaTimezone: SETTLEMENT_IANA_TZ,
      policyKey: SETTLEMENT_POLICY_KEY,
      periodStart: start.toISOString(),
      periodEnd: end.toISOString(),
    };

    this.audit.info({
      action: 'commission.monthly.start',
      outcome: 'success',
      resourceType: 'period',
      resourceId: yearMonth,
      meta: periodMeta,
    });

    // SETTLEMENT batch lock (SETTLE-001)
    const existing = await this.batches.findOne({
      where: { periodYearMonth: yearMonth, policyKey: SETTLEMENT_POLICY_KEY },
    });
    if (existing?.status === 'COMPLETED') {
      this.audit.info({
        action: 'commission.monthly.skip',
        outcome: 'success',
        resourceType: 'period',
        resourceId: yearMonth,
        meta: { reason: 'batch_already_completed', batchId: existing.id },
      });
      return {
        yearMonth,
        ...periodMeta,
        batchId: existing.id,
        status: 'SKIPPED_ALREADY_COMPLETED',
      };
    }
    if (existing?.status === 'RUNNING') {
      throw new BatchAlreadyRunningException(yearMonth);
    }

    const batch =
      existing ??
      (await this.batches.save(
        this.batches.create({
          periodYearMonth: yearMonth,
          policyKey: SETTLEMENT_POLICY_KEY,
          status: 'RUNNING',
          lockedAt: new Date(),
          meta: { ...periodMeta },
        }),
      ));
    if (existing) {
      existing.status = 'RUNNING';
      existing.lockedAt = new Date();
      existing.meta = { ...(existing.meta ?? {}), ...periodMeta };
      await this.batches.save(existing);
    }

    try {
      const started = await this.startedBase(yearMonth);
      const baseRunId = started ? started.baseRunId : await this.computeSnapshots(yearMonth);
      await this.payTeamBonuses(yearMonth, baseRunId);
      await this.payLoyalty(yearMonth);
      batch.status = 'COMPLETED';
      batch.meta = {
        ...(batch.meta ?? {}),
        ...periodMeta,
        completedAt: new Date().toISOString(),
      };
      await this.batches.save(batch);
      this.audit.info({
        action: 'commission.monthly.complete',
        outcome: 'success',
        resourceType: 'period',
        resourceId: yearMonth,
        meta: { batchId: batch.id, ...periodMeta },
      });
      return {
        yearMonth,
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
        action: 'commission.monthly',
        outcome: 'failure',
        resourceType: 'period',
        resourceId: yearMonth,
        reason,
      });
      await this.notify.toPayoutStaff(
        'Monthly commission job failed',
        `Period ${yearMonth}: ${reason}`,
        NotificationType.COMMISSION_JOB_FAILED,
        { yearMonth },
      );
      throw err;
    }
  }

  /**
   * The base snapshot could not be stored: stop before anything is paid. Without it a later refund can only be matched by
   * clocks, which does not take back everything. The batch is marked FAILED, staff are told, and a rerun starts over.
   */
  private baseSnapshotFailed(kind: string, periodKey: string, err: unknown): never {
    const reason = err instanceof Error ? err.message : String(err);
    new Logger(MonthlyCommissionJob.name).warn(
      `base snapshot of ${periodKey} not stored, nothing paid: ${reason}`,
    );
    this.audit.error({
      action: 'commission.base_snapshot.failed',
      outcome: 'failure',
      resourceType: 'period',
      resourceId: periodKey,
      reason,
      meta: { kind },
    });
    throw err;
  }

  /**
   * A failed attempt that already paid somebody must be FINISHED, not recalculated: the whole units of a bonus are shared
   * out over its lines, so a new base would hand a unit that is already paid to another line and pay the month twice.
   * The first attempt's volumes and ranks are still in the snapshots. Orders it did not count are reported as late.
   */
  private async startedBase(yearMonth: string): Promise<{ baseRunId: string | null } | null> {
    const lines = (await this.ledger.find({ where: { type: CommissionType.TEAM, periodYearMonth: yearMonth } })).filter(
      (r) => r.meta?.reversal !== true,
    );
    if (!lines.length) return null;
    const runId = lines.find((r) => typeof r.meta?.baseRunId === 'string')?.meta?.baseRunId as string | undefined;
    if (runId) await this.reportOrdersOutsideBase(yearMonth, runId);
    return { baseRunId: runId ?? null };
  }

  private async reportOrdersOutsideBase(yearMonth: string, runId: string): Promise<void> {
    const { start, end } = monthRangeSettlement(yearMonth);
    const missed: Array<{ id: string; subtotal: string }> = await this.orders.manager.query(
      `SELECT o.id, o.subtotal::text FROM orders o
        WHERE o.sales_eligible_at >= $1 AND o.sales_eligible_at < $2 AND o.status <> $3
          AND NOT EXISTS (SELECT 1 FROM commission_base_orders b WHERE b.run_id = $4 AND b.order_id = o.id)`,
      [start, end, OrderStatus.REFUNDED, runId],
    );
    for (const o of missed) {
      this.audit.warn({
        action: LATE_ORDER_AUDIT_ACTION,
        outcome: 'success',
        resourceType: 'order',
        resourceId: o.id,
        reason: 'sales_eligible_after_first_settlement_attempt',
        meta: { orderId: o.id, subtotal: o.subtotal, periodYearMonth: yearMonth, missedBy: ['TEAM'] },
      });
    }
  }

  /** Returns the id of the run whose order set was stored in commission_base_orders (null when it could not be stored). */
  async computeSnapshots(yearMonth: string): Promise<string | null> {
    const { start, end } = monthRangeSettlement(yearMonth);
    // instant the base is read: stored on the snapshot and on every TEAM row (meta.baseAt, C1-1)
    const now = new Date();
    const delivered = await this.orders
      .createQueryBuilder('o')
      .where('o.sales_eligible_at IS NOT NULL')
      .andWhere('o.status != :refunded', { refunded: OrderStatus.REFUNDED })
      .andWhere('o.sales_eligible_at >= :start', { start })
      .andWhere('o.sales_eligible_at < :end', { end })
      .getMany();

    // exact inclusion snapshot of THIS read (the array below is what the personal PV is computed from)
    const baseRunId = await recordBaseOrders(
      this.orders.manager,
      'MONTH',
      yearMonth,
      delivered.map((o) => ({ id: o.id, subtotal: o.subtotal })),
      (err) => this.baseSnapshotFailed('MONTH', yearMonth, err),
    );

    const personal = new Map<string, number>();
    for (const o of delivered) {
      const amt = Number(o.subtotal);
      personal.set(o.buyerId, (personal.get(o.buyerId) ?? 0) + amt);
    }

    // MQ-09: a rank stored by an earlier run of this month stays
    const storedRanks = new Map((await this.snapshots.find({ where: { yearMonth } })).map((s) => [s.userId, s.mlmRank]));
    const allUsers = await this.users.find();
    for (const u of allUsers) {
      const personalPv = personal.get(u.id) ?? 0;
      const downline = await this.closure.find({ where: { ancestorId: u.id } });
      let downlinePv = 0;
      for (const row of downline) {
        if (row.depth <= 0) continue;
        downlinePv += personal.get(row.descendantId) ?? 0;
      }
      await this.snapshots.save(
        this.snapshots.create({
          userId: u.id,
          yearMonth,
          personalPv: personalPv.toFixed(2),
          downlinePv: downlinePv.toFixed(2),
          mlmRank: storedRanks.get(u.id) ?? u.mlmRank,
          computedAt: now,
        }),
      );
    }
    return baseRunId;
  }

  /**
   * TEAM + A3: for each member with personal PV, walk the full upline chain.
   * Volume = personal purchases of the leaf; the leaf does NOT earn Team on
   * their own orders (includeSelf=false). Uplines compress against the leaf's %.
   * MQ-12: a beneficiary's bonus is the sum of the month over all leaves, cut to whole TWD ONCE. It is still written
   * as one row per leaf (refunds are taken back per buyer); the rows share the whole amount of the sum.
   */
  async payTeamBonuses(yearMonth: string, baseRunId: string | null = null): Promise<void> {
    const snaps = await this.snapshots.find({ where: { yearMonth } });
    const snapByUser = new Map(snaps.map((s) => [s.userId, s]));
    const users = await this.users.find();
    const byId = new Map(users.map((u) => [u.id, u]));
    const rateTable = await this.rankConfig.getRateTable();

    type TeamLine = { leaf: User; personalPv: number; ranks: number[]; r: ReturnType<typeof calcDifferential>[number] };
    const byBeneficiary = new Map<string, TeamLine[]>();
    // a fixed order, so a retried run shares the units out the same way
    for (const leaf of [...users].sort((a, b) => (a.id < b.id ? -1 : 1))) {
      const personalPv = Number(snapByUser.get(leaf.id)?.personalPv ?? 0);
      if (personalPv <= 0) continue;

      const chain: User[] = [];
      let cur: User | undefined = leaf;
      const guard = new Set<string>();
      while (cur && !guard.has(cur.id)) {
        guard.add(cur.id);
        chain.push(cur);
        cur = cur.referrerId ? byId.get(cur.referrerId) : undefined;
      }
      if (chain.length < 1) continue;

      // MQ-09: the ranks of the month's settlement, not today's
      const ranks = chain.map((c) => snapByUser.get(c.id)?.mlmRank ?? c.mlmRank);
      const results = calcDifferential(ranks, personalPv, {
        includeSelf: false, // A3: no Team on own purchases
        rateTable,
      });
      for (const r of results) {
        if (r.differential <= 0) continue;
        const id = chain[r.index].id;
        const lines = byBeneficiary.get(id) ?? [];
        byBeneficiary.set(id, lines);
        lines.push({ leaf, personalPv, ranks, r });
      }
    }

    for (const [beneficiaryId, lines] of byBeneficiary) {
      const shares = wholeSharesOfSum(
        lines.map((l) => ({ volume: l.personalPv, rate: l.r.rate, deduct: l.r.deduct })),
      );
      for (const [i, { leaf, personalPv, ranks, r }] of lines.entries()) {
        if (r.pay <= 0 && shares[i] <= 0) continue;
        await this.commissions.creditIdempotent({
          type: CommissionType.TEAM,
          beneficiaryUserId: beneficiaryId,
          beneficiaryRank: ranks[r.index],
          payoutAmount: r.pay,
          payableTwd: shares[i],
          baseAmount: personalPv,
          ratePercent: r.differential * 100,
          idempotencyKey: `TEAM:${yearMonth}:${beneficiaryId}:leaf:${leaf.id}`,
          branchRootUserId: leaf.id,
          periodYearMonth: yearMonth,
          meta: {
            differential: r.differential,
            chainRanks: ranks,
            leafUserId: leaf.id,
            includeSelf: false,
            policy: 'A3_exclude_self_purchase',
            baseAt: snapByUser.get(leaf.id)?.computedAt?.toISOString() ?? null,
            ...(baseRunId ? { baseRunId } : {}),
          },
        });
      }
    }
  }

  /**
   * MQ-08: 12 consecutive months with a single order >= 2,000 -> 28,000, again after every 12 months. Only while the
   * switch is on, and only months from the one it was switched on.
   */
  async payLoyalty(yearMonth: string): Promise<void> {
    const from = await loyaltyStartMonth(this.settings);
    if (!from || yearMonth < from) return;

    // buyer -> month -> the largest qualifying order of that month
    const byBuyer = new Map<string, Map<string, QualifyingOrder>>();
    for (const o of await loyaltyQualifyingOrders(this.orders.manager, from, yearMonth)) {
      const months = byBuyer.get(o.buyerId) ?? new Map<string, QualifyingOrder>();
      byBuyer.set(o.buyerId, months);
      if (o.subtotal > (months.get(o.yearMonth)?.subtotal ?? 0)) months.set(o.yearMonth, o);
    }
    const rows = (await this.ledger.find({ where: { type: CommissionType.LOYALTY } })).filter(
      (r) => (r.periodYearMonth ?? '') >= from,
    );
    const active = [CommissionLedgerStatus.CREDITED, CommissionLedgerStatus.PENDING];
    const snaps = await this.snapshots.find({ where: { yearMonth } });
    const rankByUser = new Map(snaps.map((s) => [s.userId, s.mlmRank]));

    for (const [userId, months] of byBuyer) {
      const own = rows.filter((r) => r.beneficiaryUserId === userId);
      const key = `LOYALTY:${yearMonth}:${userId}`;
      // this month already settled for the member and then clawed back, or a later month already paid
      if (own.some((r) => r.idempotencyKey === key && !active.includes(r.status))) continue;
      const paid = own.filter((r) => active.includes(r.status));
      if (paid.some((r) => r.periodYearMonth! > yearMonth)) continue;
      const lastPaid = paid
        .map((r) => r.periodYearMonth!)
        .filter((m) => m < yearMonth)
        .sort()
        .pop();
      const chain = loyaltyChain(months, lastPaid ? nextYearMonth(lastPaid) : from, yearMonth);
      if (chain.length < LOYALTY_MONTHS_REQUIRED) continue;

      const best = months.get(yearMonth)!;
      await this.commissions.creditIdempotent({
        type: CommissionType.LOYALTY,
        beneficiaryUserId: userId,
        beneficiaryRank: rankByUser.get(userId) ?? 0,
        payoutAmount: LOYALTY_BONUS_TWD,
        baseAmount: best.subtotal,
        ratePercent: 0,
        idempotencyKey: key,
        periodYearMonth: yearMonth,
        meta: {
          chainMonths: chain.slice(-LOYALTY_MONTHS_REQUIRED),
          consecutiveMonths: LOYALTY_MONTHS_REQUIRED,
          qualifyingOrderId: best.orderId,
          maxOrderAmount: best.subtotal,
          qualifyRule: 'MAX_SINGLE_ORDER',
          thresholdTwd: LOYALTY_MONTHLY_THRESHOLD_TWD,
          cycleNumber: paid.length + 1,
        },
      });
    }
  }
}
