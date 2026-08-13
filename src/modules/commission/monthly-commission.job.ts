import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import {
  CommissionLedgerStatus,
  CommissionType,
  LOYALTY_BONUS_TWD,
  LOYALTY_MONTHLY_THRESHOLD_TWD,
  LOYALTY_MONTHS_REQUIRED,
} from '../../common/constants/commission.constants';
import { NotificationType } from '../../common/constants/notification-type';
import { OrderStatus } from '../../common/constants/order-status';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MlmClosure } from '../mlm/entities/mlm-closure.entity';
import { MlmRankConfigService } from '../mlm/mlm-rank-config.service';
import { Order } from '../orders/entities/order.entity';
import { User } from '../users/entities/user.entity';
import { UsersService } from '../users/users.service';
import { FinanceConfigService } from '../finance/config/finance-config.service';
import { WalletNotifyService } from '../wallet/wallet-notify.service';
import { CommissionLedgerService } from './commission-ledger.service';
import { calcDifferential } from './differential.engine';
import { CommissionLedger } from './entities/commission-ledger.entity';
import { MonthlyVolumeSnapshot } from './entities/monthly-volume-snapshot.entity';
import {
  GlobalFundSettlement,
  SettlementBatch,
} from './entities/settlement-batch.entity';
import { allocateEvenlyMoney, previousYearMonthUtc } from './money-alloc';
import {
  monthRangeSettlement,
  previousYearMonthSettlement,
  SETTLEMENT_IANA_TZ,
  SETTLEMENT_TIMEZONE,
} from './settlement-time';

// ── Types used by listMonthlyOverview / buildGlobalFundOverview ───────────────

export type GlobalFundBeneficiary = {
  userId: string;
  email: string;
  fullName: string | null;
  mlmRank: number;
  payoutAmount: string;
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

export type MonthlyCommissionOverviewRow = {
  yearMonth: string;
  deliveredOrderCount: number;
  gmv: string;
  /** @deprecated use globalFund.poolPerTier */
  globalFundEstimate: string;
  globalFund: GlobalFundOverview;
  hasDeliveredVolume: boolean;
  credited: {
    teamCount: number;
    teamPayoutTotal: string;
    globalCount: number;
    globalPayoutTotal: string;
    loyaltyCount: number;
    loyaltyPayoutTotal: string;
  };
  /** Hint for admin UI: which months are worth calling run-monthly. */
  suggestedAction: 'RUN' | 'RE_RUN_IDEMPOTENT' | 'NO_VOLUME';
};

// ─────────────────────────────────────────────────────────────────────────────

/** @deprecated Fallback only — prefer dynamic tiers from MlmRankConfigService.getGlobalFundTiers() */
const FALLBACK_GLOBAL_FUND_TIERS = [5, 6, 7, 8, 9, 10];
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
    @InjectRepository(GlobalFundSettlement)
    private readonly globalSettlements: Repository<GlobalFundSettlement>,
    private readonly usersService: UsersService,
    private readonly commissions: CommissionLedgerService,
    private readonly rankConfig: MlmRankConfigService,
    private readonly financeConfig: FinanceConfigService,
    private readonly audit: AuditLogger,
    private readonly notify: WalletNotifyService,
  ) {}

  // ── Cron ─────────────────────────────────────────────────────────────────────

  /** 02:00 GMT+8 on the 1st — settle previous settlement calendar month. */
  @Cron('0 2 1 * *', { timeZone: SETTLEMENT_IANA_TZ })
  async runScheduled(): Promise<void> {
    await this.runForMonth(previousYearMonthSettlement());
  }

  // ── Admin overview ────────────────────────────────────────────────────────────

  /**
   * Sales-eligible GMV by GMT+8 calendar month (sales_eligible_at) + monthly ledger totals.
   * Used by admin UI to pick yearMonth for run-monthly.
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
    const creditedByMonth = new Map<
      string,
      {
        teamCount: number;
        teamPayout: number;
        globalCount: number;
        globalPayout: number;
        loyaltyCount: number;
        loyaltyPayout: number;
      }
    >();
    const globalRowsByMonth = new Map<string, CommissionLedger[]>();
    const allUsers = await this.users.find();
    const userById = new Map(allUsers.map((u) => [u.id, u]));

    if (yearMonths.length > 0) {
      const ledgerRows = await this.ledger
        .createQueryBuilder('c')
        .select('c.period_year_month', 'yearMonth')
        .addSelect('c.type', 'type')
        .addSelect('COUNT(*)', 'cnt')
        .addSelect('COALESCE(SUM(c.payout_amount), 0)', 'payout')
        .where('c.period_year_month IN (:...yms)', { yms: yearMonths })
        .andWhere('c.status = :status', { status: CommissionLedgerStatus.CREDITED })
        .andWhere('c.type IN (:...types)', {
          types: [CommissionType.TEAM, CommissionType.GLOBAL, CommissionType.LOYALTY],
        })
        .groupBy('c.period_year_month')
        .addGroupBy('c.type')
        .getRawMany<{
          yearMonth: string;
          type: CommissionType;
          cnt: string;
          payout: string;
        }>();

      for (const row of ledgerRows) {
        const cur = creditedByMonth.get(row.yearMonth) ?? {
          teamCount: 0, teamPayout: 0,
          globalCount: 0, globalPayout: 0,
          loyaltyCount: 0, loyaltyPayout: 0,
        };
        const cnt = Number(row.cnt);
        const payout = Number(row.payout);
        if (row.type === CommissionType.TEAM) {
          cur.teamCount = cnt; cur.teamPayout = payout;
        } else if (row.type === CommissionType.GLOBAL) {
          cur.globalCount = cnt; cur.globalPayout = payout;
        } else if (row.type === CommissionType.LOYALTY) {
          cur.loyaltyCount = cnt; cur.loyaltyPayout = payout;
        }
        creditedByMonth.set(row.yearMonth, cur);
      }

      const globalLedgers = await this.ledger.find({
        where: {
          periodYearMonth: In(yearMonths),
          type: CommissionType.GLOBAL,
          status: In([
            CommissionLedgerStatus.CREDITED,
            CommissionLedgerStatus.PENDING,
          ]),
        },
      });
      for (const row of globalLedgers) {
        const ym = row.periodYearMonth;
        if (!ym) continue;
        const list = globalRowsByMonth.get(ym) ?? [];
        list.push(row);
        globalRowsByMonth.set(ym, list);
      }
    }

    const globalFundPercent = await this.financeConfig.getGlobalFundPercent();
    const globalFundTiers = await this.rankConfig.getGlobalFundTiers();

    const settlementRows =
      yearMonths.length > 0
        ? await this.globalSettlements.find({
            where: { periodYearMonth: In(yearMonths) },
          })
        : [];
    const settlementsByMonth = new Map<string, Map<number, GlobalFundSettlement>>();
    for (const s of settlementRows) {
      const m = settlementsByMonth.get(s.periodYearMonth) ?? new Map();
      m.set(s.tier, s);
      settlementsByMonth.set(s.periodYearMonth, m);
    }

    return gmvRows.map((r) => {
      const gmv = Number(r.gmv);
      const credited = creditedByMonth.get(r.yearMonth);
      const hasVolume = gmv > 0;
      const hasMonthlyCredits = Boolean(
        credited &&
          (credited.teamCount > 0 ||
            credited.globalCount > 0 ||
            credited.loyaltyCount > 0),
      );

      let suggestedAction: MonthlyCommissionOverviewRow['suggestedAction'] = 'NO_VOLUME';
      if (hasVolume && !hasMonthlyCredits) suggestedAction = 'RUN';
      else if (hasVolume && hasMonthlyCredits) suggestedAction = 'RE_RUN_IDEMPOTENT';

      const poolPerTier = Number((gmv * globalFundPercent).toFixed(2));
      const monthGlobalRows = globalRowsByMonth.get(r.yearMonth) ?? [];
      const monthSettlements = settlementsByMonth.get(r.yearMonth) ?? new Map();

      return {
        yearMonth: r.yearMonth,
        deliveredOrderCount: Number(r.orderCount),
        gmv: gmv.toFixed(2),
        globalFundEstimate: poolPerTier.toFixed(2),
        globalFund: this.buildGlobalFundOverview({
          poolPerTier,
          globalFundPercent,
          globalRows: monthGlobalRows,
          users: allUsers,
          userById,
          settlementsByTier: monthSettlements,
          globalFundTiers,
        }),
        hasDeliveredVolume: hasVolume,
        credited: {
          teamCount: credited?.teamCount ?? 0,
          teamPayoutTotal: (credited?.teamPayout ?? 0).toFixed(2),
          globalCount: credited?.globalCount ?? 0,
          globalPayoutTotal: (credited?.globalPayout ?? 0).toFixed(2),
          loyaltyCount: credited?.loyaltyCount ?? 0,
          loyaltyPayoutTotal: (credited?.loyaltyPayout ?? 0).toFixed(2),
        },
        suggestedAction,
      };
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

    const toBeneficiary = (row: CommissionLedger): GlobalFundBeneficiary => {
      const u = input.userById.get(row.beneficiaryUserId);
      return {
        userId: row.beneficiaryUserId,
        email: u?.email ?? '',
        fullName: u?.fullName ?? null,
        mlmRank: row.beneficiaryRank,
        payoutAmount: Number(row.payoutAmount).toFixed(2),
      };
    };

    const tiers: GlobalFundTierBreakdown[] = (input.globalFundTiers ?? FALLBACK_GLOBAL_FUND_TIERS).map((tier) => {
      const rows = byTier.get(tier) ?? [];
      const settlement = input.settlementsByTier.get(tier);
      const currentEligible = input.users.filter((u) => u.mlmRank >= tier);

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
            typeof paidTotal === 'string' ? paidTotal : Number(paidTotal).toFixed(2),
          companyKept: '0.00',
          beneficiaries,
        };
      }

      // No settlement record → not run (do not infer COMPANY_KEPT from other tiers)
      const share =
        currentEligible.length > 0
          ? Number((pool / currentEligible.length).toFixed(2))
          : 0;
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
      note: 'Mỗi tier chia full pool 2% GMV (stack). COMPANY_KEPT chỉ khi có settlement record tier trống.',
    };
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
      throw new Error(`Settlement batch already RUNNING for ${yearMonth}`);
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
      await this.computeSnapshots(yearMonth);
      await this.payTeamBonuses(yearMonth);
      await this.payLoyalty(yearMonth);
      await this.payGlobalFunds(yearMonth);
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

  async computeSnapshots(yearMonth: string): Promise<void> {
    const { start, end } = monthRangeSettlement(yearMonth);
    const delivered = await this.orders
      .createQueryBuilder('o')
      .where('o.sales_eligible_at IS NOT NULL')
      .andWhere('o.status != :refunded', { refunded: OrderStatus.REFUNDED })
      .andWhere('o.sales_eligible_at >= :start', { start })
      .andWhere('o.sales_eligible_at < :end', { end })
      .getMany();

    const personal = new Map<string, number>();
    const maxOrder = new Map<string, { amount: number; orderId: string }>();
    for (const o of delivered) {
      const amt = Number(o.subtotal);
      personal.set(o.buyerId, (personal.get(o.buyerId) ?? 0) + amt);
      const prev = maxOrder.get(o.buyerId);
      if (!prev || amt > prev.amount) {
        maxOrder.set(o.buyerId, { amount: amt, orderId: o.id });
      }
    }

    const allUsers = await this.users.find();
    const now = new Date();
    for (const u of allUsers) {
      const personalPv = personal.get(u.id) ?? 0;
      const downline = await this.closure.find({ where: { ancestorId: u.id } });
      let downlinePv = 0;
      for (const row of downline) {
        if (row.depth <= 0) continue;
        downlinePv += personal.get(row.descendantId) ?? 0;
      }
      const max = maxOrder.get(u.id);
      await this.snapshots.save(
        this.snapshots.create({
          userId: u.id,
          yearMonth,
          personalPv: personalPv.toFixed(2),
          downlinePv: downlinePv.toFixed(2),
          computedAt: now,
          // stash qualify hint in unused path via note-less: downlinePv only numeric —
          // qualifyingOrderId tracked in payLoyalty from maxOrder map reloaded
        }),
      );
      // Attach ephemeral qualify data on user meta via map consumed in payLoyalty
      (u as User & { _qualifyingOrderId?: string; _maxOrderAmount?: number })._qualifyingOrderId =
        max && max.amount >= LOYALTY_MONTHLY_THRESHOLD_TWD ? max.orderId : undefined;
      (u as User & { _maxOrderAmount?: number })._maxOrderAmount = max?.amount ?? 0;
    }
    // stash for payLoyalty in same process
    this._qualifyCache = new Map(
      allUsers.map((u) => {
        const ext = u as User & {
          _qualifyingOrderId?: string;
          _maxOrderAmount?: number;
        };
        return [
          u.id,
          {
            qualifyingOrderId: ext._qualifyingOrderId ?? null,
            maxOrderAmount: ext._maxOrderAmount ?? 0,
          },
        ];
      }),
    );
  }

  private _qualifyCache = new Map<
    string,
    { qualifyingOrderId: string | null; maxOrderAmount: number }
  >();

  /**
   * TEAM + A3: for each member with personal PV, walk the full upline chain.
   * Volume = personal purchases of the leaf; the leaf does NOT earn Team on
   * their own orders (includeSelf=false). Uplines compress against the leaf's %.
   */
  async payTeamBonuses(yearMonth: string): Promise<void> {
    const snaps = await this.snapshots.find({ where: { yearMonth } });
    const snapByUser = new Map(snaps.map((s) => [s.userId, s]));
    const users = await this.users.find();
    const byId = new Map(users.map((u) => [u.id, u]));
    const rateTable = await this.rankConfig.getRateTable();

    for (const leaf of users) {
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

      const ranks = chain.map((c) => c.mlmRank);
      const results = calcDifferential(ranks, personalPv, {
        includeSelf: false, // A3: no Team on own purchases
        rateTable,
      });
      for (const r of results) {
        if (r.pay <= 0) continue;
        const beneficiary = chain[r.index];
        await this.commissions.creditIdempotent({
          type: CommissionType.TEAM,
          beneficiaryUserId: beneficiary.id,
          beneficiaryRank: beneficiary.mlmRank,
          payoutAmount: r.pay,
          baseAmount: personalPv,
          ratePercent: r.differential * 100,
          idempotencyKey: `TEAM:${yearMonth}:${beneficiary.id}:leaf:${leaf.id}`,
          branchRootUserId: leaf.id,
          periodYearMonth: yearMonth,
          meta: {
            differential: r.differential,
            chainRanks: ranks,
            leafUserId: leaf.id,
            includeSelf: false,
            policy: 'A3_exclude_self_purchase',
          },
        });
      }
    }
  }

  async payLoyalty(yearMonth: string): Promise<void> {
    const snaps = await this.snapshots.find({ where: { yearMonth } });
    for (const snap of snaps) {
      const user = await this.usersService.findById(snap.userId);
      if (!user) continue;

      // Idempotent: already processed this month
      if (user.lastLoyaltyQualifiedMonth === yearMonth) {
        continue;
      }

      const qualify = this._qualifyCache.get(user.id) ?? {
        qualifyingOrderId: null,
        maxOrderAmount: 0,
      };

      // If cache cold (re-entry), recompute max order from DB
      let maxOrderAmount = qualify.maxOrderAmount;
      let qualifyingOrderId = qualify.qualifyingOrderId;
      if (!this._qualifyCache.has(user.id)) {
        const { start, end } = monthRangeSettlement(yearMonth);
        const orders = await this.orders
          .createQueryBuilder('o')
          .where('o.buyer_id = :buyerId', { buyerId: user.id })
          .andWhere('o.sales_eligible_at IS NOT NULL')
          .andWhere('o.status != :refunded', { refunded: OrderStatus.REFUNDED })
          .andWhere('o.sales_eligible_at >= :start', { start })
          .andWhere('o.sales_eligible_at < :end', { end })
          .getMany();
        maxOrderAmount = 0;
        qualifyingOrderId = null;
        for (const o of orders) {
          const amt = Number(o.subtotal);
          if (amt > maxOrderAmount) {
            maxOrderAmount = amt;
            if (amt >= LOYALTY_MONTHLY_THRESHOLD_TWD) qualifyingOrderId = o.id;
          }
        }
      }

      // LOY-001: qualify only if a single order >= threshold (not SUM)
      const qualified = maxOrderAmount >= LOYALTY_MONTHLY_THRESHOLD_TWD;

      let next = user.consecutiveQualifyingMonths;
      let gapResetBeforeThisMonth = false;
      if (!qualified) {
        next = 0;
      } else {
        const prevMonth = previousYearMonthUtc(yearMonth);
        if (
          user.lastLoyaltyQualifiedMonth &&
          user.lastLoyaltyQualifiedMonth !== prevMonth &&
          user.lastLoyaltyQualifiedMonth !== yearMonth
        ) {
          // gap → reset then count this month
          next = 1;
          gapResetBeforeThisMonth = true;
        } else {
          next = next + 1;
        }
      }

      if (qualified && next >= LOYALTY_MONTHS_REQUIRED) {
        const priorCycles = await this.ledger.count({
          where: {
            beneficiaryUserId: user.id,
            type: CommissionType.LOYALTY,
            status: In([
              CommissionLedgerStatus.CREDITED,
              CommissionLedgerStatus.PENDING,
            ]),
          },
        });
        await this.commissions.creditIdempotent({
          type: CommissionType.LOYALTY,
          beneficiaryUserId: user.id,
          beneficiaryRank: user.mlmRank,
          payoutAmount: LOYALTY_BONUS_TWD,
          baseAmount: maxOrderAmount,
          ratePercent: 0,
          idempotencyKey: `LOYALTY:${yearMonth}:${user.id}`,
          periodYearMonth: yearMonth,
          meta: {
            consecutiveMonths: next,
            qualifyingOrderId,
            maxOrderAmount,
            qualifyRule: 'MAX_SINGLE_ORDER',
            thresholdTwd: LOYALTY_MONTHLY_THRESHOLD_TWD,
            cycleNumber: priorCycles + 1,
            gapResetBeforeThisMonth,
          },
        });
        next = 0;
      }

      await this.usersService.updateLoyaltyProgress(user.id, {
        consecutiveQualifyingMonths: next,
        lastLoyaltyQualifiedMonth: qualified
          ? yearMonth
          : user.lastLoyaltyQualifiedMonth,
      });
    }
  }

  async payGlobalFunds(yearMonth: string): Promise<void> {
    const { start, end } = monthRangeSettlement(yearMonth);
    const row = await this.orders
      .createQueryBuilder('o')
      .select('COALESCE(SUM(o.subtotal),0)', 'gmv')
      .where('o.sales_eligible_at IS NOT NULL')
      .andWhere('o.status != :refunded', { refunded: OrderStatus.REFUNDED })
      .andWhere('o.sales_eligible_at >= :start', { start })
      .andWhere('o.sales_eligible_at < :end', { end })
      .getRawOne<{ gmv: string }>();
    const gmv = Number(row?.gmv ?? 0);
    if (gmv <= 0) return;

    const globalFundPercent = await this.financeConfig.getGlobalFundPercent();
    // Six independent global funds (R5–R10): each fund = GMV × percent (e.g. 2%).
    // Eligible for tier T = all members with rank ≥ T; share = fundAmount ÷ eligible count.
    // Max company payout = numTiers × fundAmount when every tier has claimants.
    const fundAmount = Number((gmv * globalFundPercent).toFixed(2));
    const users = await this.users.find();
    // GBL-004: snapshot ranks at cutoff (current ranks frozen into settlement meta)
    const rankSnapshot = new Map(users.map((u) => [u.id, u.mlmRank]));
    const globalFundTiers =
      (await this.rankConfig.getGlobalFundTiers()) ?? FALLBACK_GLOBAL_FUND_TIERS;

    if (globalFundTiers.length === 0) return;

    for (const tier of globalFundTiers) {
      const existingSettle = await this.globalSettlements.findOne({
        where: { periodYearMonth: yearMonth, tier },
      });
      if (existingSettle) continue;

      const eligible = users
        .filter((u) => (rankSnapshot.get(u.id) ?? 0) >= tier)
        .sort((a, b) => a.id.localeCompare(b.id));

      if (eligible.length === 0) {
        await this.globalSettlements.save(
          this.globalSettlements.create({
            periodYearMonth: yearMonth,
            tier,
            status: 'COMPANY_KEPT',
            poolAmount: fundAmount.toFixed(2),
            paidTotal: '0.00',
            eligibleCount: 0,
            reason: 'no_eligible_members',
          }),
        );
        continue;
      }

      const shares = allocateEvenlyMoney(fundAmount, eligible.length);
      let paidTotal = 0;
      for (let i = 0; i < eligible.length; i++) {
        const u = eligible[i];
        const share = shares[i];
        if (share <= 0) continue;
        paidTotal += share;
        await this.commissions.creditIdempotent({
          type: CommissionType.GLOBAL,
          beneficiaryUserId: u.id,
          beneficiaryRank: rankSnapshot.get(u.id) ?? u.mlmRank,
          payoutAmount: share,
          baseAmount: fundAmount,
          ratePercent: globalFundPercent * 100,
          idempotencyKey: `GLOBAL:${yearMonth}:${tier}:${u.id}`,
          periodYearMonth: yearMonth,
          meta: {
            tier,
            gmv,
            fundAmount,
            eligible: eligible.length,
            rankSnapshot: rankSnapshot.get(u.id),
          },
        });
      }

      await this.globalSettlements.save(
        this.globalSettlements.create({
          periodYearMonth: yearMonth,
          tier,
          status: 'PAID',
          poolAmount: fundAmount.toFixed(2),
          paidTotal: paidTotal.toFixed(2),
          eligibleCount: eligible.length,
          reason: null,
        }),
      );
    }
  }
}
