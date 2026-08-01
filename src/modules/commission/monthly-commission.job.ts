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
import { DEFAULT_RANK_CONFIGS } from '../mlm/mlm-rank-config.service';
import { Order } from '../orders/entities/order.entity';
import { User } from '../users/entities/user.entity';
import { UsersService } from '../users/users.service';
import { FinanceConfigService } from '../finance/config/finance-config.service';
import { WalletNotifyService } from '../wallet/wallet-notify.service';
import { CommissionLedgerService } from './commission-ledger.service';
import { calcDifferential } from './differential.engine';
import { CommissionLedger } from './entities/commission-ledger.entity';
import { MonthlyVolumeSnapshot } from './entities/monthly-volume-snapshot.entity';

export type GlobalFundBeneficiary = {
  userId: string;
  email: string;
  fullName: string | null;
  mlmRank: number;
  payoutAmount: string;
};

export type GlobalFundTierBreakdown = {
  tier: number;
  /** PAID = có credit; COMPANY_KEPT = không ai đủ rank; PENDING = chưa chạy job (ước theo rank hiện tại) */
  status: 'PAID' | 'COMPANY_KEPT' | 'PENDING';
  eligibleCount: number;
  paidTotal: string;
  companyKept: string;
  beneficiaries: GlobalFundBeneficiary[];
};

export type GlobalFundOverview = {
  /** 2% of month GMV — mỗi tier dùng chung mức pool này (stack). */
  percent: number;
  poolPerTier: string;
  tiers: GlobalFundTierBreakdown[];
  /** Seed / credit không gắn tier (vd. UCASE E35). */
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
  /** Hint for FE: which months are worth calling run-monthly. */
  suggestedAction: 'RUN' | 'RE_RUN_IDEMPOTENT' | 'NO_VOLUME';
};

const GLOBAL_FUND_TIERS = [5, 6, 7, 10] as const;

// ── Admin commission report types ──────────────────────────────────────────

// ── Referral entry — enriched with order + buyer info ─────────────────────
export type ReferralCommissionEntry = {
  ledgerId: string;
  payoutAmount: string;
  baseAmount: string;
  ratePercent: string;
  sourceOrderId: string | null;
  /** Human-readable order code e.g. ORD-00001 */
  orderCode: string | null;
  orderTotal: string | null;
  deliveredAt: Date | null;
  buyerId: string | null;
  buyerEmail: string | null;
  buyerFullName: string | null;
  creditedAt: Date | null;
};

// ── Team entry — enriched with differential audit fields ─────────────────
export type TeamCommissionEntry = {
  ledgerId: string;
  payoutAmount: string;
  baseAmount: string;
  /** Beneficiary's own team % for their rank */
  teamPercent: string;
  /** Highest % already paid by a node below in the chain */
  maxBelow: string;
  /** paidPercent = teamPercent - maxBelow */
  paidPercent: string;
  /** Full chain from buyer up to beneficiary: [{userId, rank, teamPercent}] */
  chainNodes: { userId: string; mlmRank: number; teamPercent: number }[];
  /** F1 branch root whose volume triggered this entry */
  branchRootUserId: string | null;
  creditedAt: Date | null;
};

// ── Generic entry for GLOBAL / LOYALTY ───────────────────────────────────
export type GenericCommissionEntry = {
  ledgerId: string;
  payoutAmount: string;
  baseAmount: string;
  ratePercent: string;
  meta: Record<string, unknown> | null;
  creditedAt: Date | null;
};

export type CommissionUserRow<E = GenericCommissionEntry> = {
  userId: string;
  email: string;
  fullName: string | null;
  mlmRank: number;
  rankName: string;
  totalPayout: string;
  entries: E[];
};

export type CommissionTypeSummary<E = GenericCommissionEntry> = {
  type: CommissionType;
  recipientCount: number;
  totalPayout: string;
  users: CommissionUserRow<E>[];
};

export type GlobalFundTierReport = {
  tier: number;
  poolAmount: string;
  status: 'PAID' | 'COMPANY_KEPT' | 'NOT_RUN';
  eligibleCount: number;
  paidTotal: string;
  companyKept: string;
  users: CommissionUserRow<GenericCommissionEntry>[];
};

export type CommissionReportKpi = {
  /** Total commission / GMV × 100 */
  commissionToGmvPercent: string;
  totalEntries: number;
  totalRecipients: number;
  /** Sum of global tier pools that went to company (no eligible users) */
  companyKeptTotal: string;
  /**
   * COMPLETED  — batch ran and credited at least one row this period
   * NOT_RUN    — GMV > 0 but no monthly batch rows found
   * NO_VOLUME  — GMV = 0
   */
  batchStatus: 'COMPLETED' | 'NOT_RUN' | 'NO_VOLUME';
  generatedAt: Date;
};

export type CommissionReport = {
  yearMonth: string;
  gmv: string;
  deliveredOrderCount: number;
  globalFundPercent: number;
  globalPoolPerTier: string;
  grandTotalPayout: string;
  kpi: CommissionReportKpi;
  referral: CommissionTypeSummary<ReferralCommissionEntry>;
  team: CommissionTypeSummary<TeamCommissionEntry>;
  global: CommissionTypeSummary<GenericCommissionEntry> & { tiers: GlobalFundTierReport[] };
  loyalty: CommissionTypeSummary<GenericCommissionEntry>;
};

// ── Loyalty history types ─────────────────────────────────────────────────
export type LoyaltyMonthRow = {
  yearMonth: string;
  personalPv: string;
  qualified: boolean;
  /** Running streak count up to and including this month (reset to 0 on miss) */
  streakAfter: number;
  status: 'QUALIFIED' | 'RESET' | 'NO_DATA';
};

export type LoyaltyHistoryReport = {
  userId: string;
  email: string;
  fullName: string | null;
  mlmRank: number;
  rankName: string;
  currentStreak: number;
  months: LoyaltyMonthRow[];
  /** Bonus credits in this period */
  bonusEntries: GenericCommissionEntry[];
};

function previousYearMonth(d = new Date()): string {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  const y = x.getUTCFullYear();
  const m = String(x.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function monthRangeUtc(yearMonth: string): { start: Date; end: Date } {
  const [y, m] = yearMonth.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, 1, 0, 0, 0));
  const end = new Date(Date.UTC(y, m, 1, 0, 0, 0));
  return { start, end };
}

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
    private readonly usersService: UsersService,
    private readonly commissions: CommissionLedgerService,
    private readonly financeConfig: FinanceConfigService,
    private readonly audit: AuditLogger,
    private readonly notify: WalletNotifyService,
  ) {}

  /** 02:00 UTC on the 1st — process previous calendar month. */
  @Cron('0 2 1 * *')
  async runScheduled(): Promise<void> {
    const ym = previousYearMonth();
    await this.runForMonth(ym);
  }

  /**
   * Admin overview: DELIVERED GMV by UTC calendar month + monthly ledger totals.
   * Use this to pick `yearMonth` for POST /admin/mlm/commissions/run-monthly.
   */
  async listMonthlyOverview(
    monthsBack = 12,
  ): Promise<MonthlyCommissionOverviewRow[]> {
    const limit = Math.min(Math.max(monthsBack, 1), 36);
    const gmvRows = await this.orders
      .createQueryBuilder('o')
      .select(
        `to_char(date_trunc('month', o.delivered_at AT TIME ZONE 'UTC'), 'YYYY-MM')`,
        'yearMonth',
      )
      .addSelect('COUNT(*)', 'orderCount')
      .addSelect('COALESCE(SUM(o.subtotal), 0)', 'gmv')
      .where('o.status = :status', { status: OrderStatus.DELIVERED })
      .andWhere('o.delivered_at IS NOT NULL')
      .groupBy(
        `to_char(date_trunc('month', o.delivered_at AT TIME ZONE 'UTC'), 'YYYY-MM')`,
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
        .andWhere('c.status = :status', {
          status: CommissionLedgerStatus.CREDITED,
        })
        .andWhere('c.type IN (:...types)', {
          types: [
            CommissionType.TEAM,
            CommissionType.GLOBAL,
            CommissionType.LOYALTY,
          ],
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
          teamCount: 0,
          teamPayout: 0,
          globalCount: 0,
          globalPayout: 0,
          loyaltyCount: 0,
          loyaltyPayout: 0,
        };
        const cnt = Number(row.cnt);
        const payout = Number(row.payout);
        if (row.type === CommissionType.TEAM) {
          cur.teamCount = cnt;
          cur.teamPayout = payout;
        } else if (row.type === CommissionType.GLOBAL) {
          cur.globalCount = cnt;
          cur.globalPayout = payout;
        } else if (row.type === CommissionType.LOYALTY) {
          cur.loyaltyCount = cnt;
          cur.loyaltyPayout = payout;
        }
        creditedByMonth.set(row.yearMonth, cur);
      }

      const globalLedgers = await this.ledger.find({
        where: {
          periodYearMonth: In(yearMonths),
          type: CommissionType.GLOBAL,
          status: CommissionLedgerStatus.CREDITED,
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
      let suggestedAction: MonthlyCommissionOverviewRow['suggestedAction'] =
        'NO_VOLUME';
      if (hasVolume && !hasMonthlyCredits) {
        suggestedAction = 'RUN';
      } else if (hasVolume && hasMonthlyCredits) {
        suggestedAction = 'RE_RUN_IDEMPOTENT';
      }

      const poolPerTier = Number((gmv * globalFundPercent).toFixed(2));
      const monthGlobalRows = globalRowsByMonth.get(r.yearMonth) ?? [];
      const settledByJob = monthGlobalRows.some((row) => {
        const t = row.meta?.tier;
        return typeof t === 'number' || (typeof t === 'string' && t !== '');
      });
      const globalFund = this.buildGlobalFundOverview({
        poolPerTier,
        globalFundPercent,
        globalRows: monthGlobalRows,
        users: allUsers,
        userById,
        settledByJob,
      });

      return {
        yearMonth: r.yearMonth,
        deliveredOrderCount: Number(r.orderCount),
        gmv: gmv.toFixed(2),
        globalFundEstimate: poolPerTier.toFixed(2),
        globalFund,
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
    settledByJob: boolean;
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

    const tiers: GlobalFundTierBreakdown[] = GLOBAL_FUND_TIERS.map((tier) => {
      const rows = byTier.get(tier) ?? [];
      const currentEligible = input.users.filter((u) => u.mlmRank >= tier);
      if (rows.length > 0) {
        const beneficiaries = rows.map(toBeneficiary);
        const paidTotal = rows.reduce((s, r) => s + Number(r.payoutAmount), 0);
        return {
          tier,
          status: 'PAID' as const,
          eligibleCount:
            typeof rows[0]?.meta?.eligible === 'number'
              ? rows[0].meta.eligible
              : beneficiaries.length,
          paidTotal: paidTotal.toFixed(2),
          companyKept: '0.00',
          beneficiaries,
        };
      }

      if (input.settledByJob) {
        return {
          tier,
          status: 'COMPANY_KEPT' as const,
          eligibleCount: 0,
          paidTotal: '0.00',
          companyKept: pool.toFixed(2),
          beneficiaries: [],
        };
      }

      if (currentEligible.length === 0) {
        return {
          tier,
          status: 'COMPANY_KEPT' as const,
          eligibleCount: 0,
          paidTotal: '0.00',
          companyKept: pool.toFixed(2),
          beneficiaries: [],
        };
      }

      const share = Number((pool / currentEligible.length).toFixed(2));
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
    const totalCompanyKept = tiers.reduce(
      (s, t) => s + Number(t.companyKept),
      0,
    );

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
      note: 'Mỗi tier chia full pool 2% GMV (stack). Tier không có ai rank đủ → công ty giữ đúng 1 pool.',
    };
  }

  async runForMonth(yearMonth: string): Promise<void> {
    this.audit.info({
      action: 'commission.monthly.start',
      outcome: 'success',
      resourceType: 'period',
      resourceId: yearMonth,
    });
    try {
      await this.computeSnapshots(yearMonth);
      await this.payTeamBonuses(yearMonth);
      await this.payLoyalty(yearMonth);
      await this.payGlobalFunds(yearMonth);
      this.audit.info({
        action: 'commission.monthly.complete',
        outcome: 'success',
        resourceType: 'period',
        resourceId: yearMonth,
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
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
    const { start, end } = monthRangeUtc(yearMonth);
    const delivered = await this.orders
      .createQueryBuilder('o')
      .where('o.status = :status', { status: OrderStatus.DELIVERED })
      .andWhere('o.delivered_at >= :start', { start })
      .andWhere('o.delivered_at < :end', { end })
      .getMany();

    const personal = new Map<string, number>();
    for (const o of delivered) {
      personal.set(
        o.buyerId,
        (personal.get(o.buyerId) ?? 0) + Number(o.subtotal),
      );
    }

    const allUsers = await this.users.find();
    const now = new Date();
    for (const u of allUsers) {
      const personalPv = personal.get(u.id) ?? 0;
      const downline = await this.closure.find({
        where: { ancestorId: u.id },
      });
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
          computedAt: now,
        }),
      );
    }
  }

  /**
   * For each user with downline PV, walk each F1 branch: volume of that F1's
   * personal+downline in month, then differential along path F1→…→user.
   * Simplified MVP: treat entire downline_pv as one volume under max F1 rate
   * path — actually compute per direct F1 branch.
   */
  async payTeamBonuses(yearMonth: string): Promise<void> {
    const snaps = await this.snapshots.find({ where: { yearMonth } });
    const snapByUser = new Map(snaps.map((s) => [s.userId, s]));
    const users = await this.users.find();
    const byId = new Map(users.map((u) => [u.id, u]));

    for (const user of users) {
      const f1s = await this.closure.find({
        where: { ancestorId: user.id, depth: 1 },
      });
      for (const f1 of f1s) {
        const f1User = byId.get(f1.descendantId);
        if (!f1User) continue;
        const branchVolume =
          Number(snapByUser.get(f1.descendantId)?.personalPv ?? 0) +
          Number(snapByUser.get(f1.descendantId)?.downlinePv ?? 0);
        if (branchVolume <= 0) continue;

        // Chain from F1 up to current user (inclusive of F1 as volume source)
        const chain: User[] = [];
        let cur: User | undefined = f1User;
        const guard = new Set<string>();
        while (cur && !guard.has(cur.id)) {
          guard.add(cur.id);
          chain.push(cur);
          if (cur.id === user.id) break;
          cur = cur.referrerId ? byId.get(cur.referrerId) : undefined;
        }
        if (!chain.length || chain[chain.length - 1]?.id !== user.id) continue;

        const ranks = chain.map((c) => c.mlmRank);
        const results = calcDifferential(ranks, branchVolume, {
          includeSelf: false,
        });
        for (const r of results) {
          if (r.pay <= 0) continue;
          const beneficiary = chain[r.index];
          await this.commissions.creditIdempotent({
            type: CommissionType.TEAM,
            beneficiaryUserId: beneficiary.id,
            beneficiaryRank: beneficiary.mlmRank,
            payoutAmount: r.pay,
            baseAmount: branchVolume,
            ratePercent: r.differential * 100,
            idempotencyKey: `TEAM:${yearMonth}:${beneficiary.id}:${f1.descendantId}`,
            branchRootUserId: f1.descendantId,
            periodYearMonth: yearMonth,
            meta: { differential: r.differential, chainRanks: ranks },
          });
        }
      }
    }
  }

  async payLoyalty(yearMonth: string): Promise<void> {
    const snaps = await this.snapshots.find({ where: { yearMonth } });
    for (const snap of snaps) {
      const user = await this.usersService.findById(snap.userId);
      if (!user) continue;
      const personal = Number(snap.personalPv);
      let next = user.consecutiveQualifyingMonths;
      if (personal >= LOYALTY_MONTHLY_THRESHOLD_TWD) {
        next += 1;
      } else {
        next = 0;
      }

      if (next >= LOYALTY_MONTHS_REQUIRED) {
        await this.commissions.creditIdempotent({
          type: CommissionType.LOYALTY,
          beneficiaryUserId: user.id,
          beneficiaryRank: user.mlmRank,
          payoutAmount: LOYALTY_BONUS_TWD,
          baseAmount: personal,
          ratePercent: 0,
          idempotencyKey: `LOYALTY:${yearMonth}:${user.id}`,
          periodYearMonth: yearMonth,
          meta: { consecutiveMonths: next },
        });
        next = 0;
      }
      await this.usersService.updateConsecutiveQualifyingMonths(user.id, next);
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Admin commission report — all 4 types for a given yearMonth
  // ─────────────────────────────────────────────────────────────────────────

  async getCommissionReport(yearMonth: string): Promise<CommissionReport> {
    const { start, end } = monthRangeUtc(yearMonth);

    // ── GMV ──────────────────────────────────────────────────────────────────
    const gmvRow = await this.orders
      .createQueryBuilder('o')
      .select('COALESCE(SUM(o.subtotal), 0)', 'gmv')
      .addSelect('COUNT(*)', 'orderCount')
      .where('o.status = :status', { status: OrderStatus.DELIVERED })
      .andWhere('o.delivered_at >= :start', { start })
      .andWhere('o.delivered_at < :end', { end })
      .getRawOne<{ gmv: string; orderCount: string }>();

    const gmv = Number(gmvRow?.gmv ?? 0);
    const deliveredOrderCount = Number(gmvRow?.orderCount ?? 0);

    // ── All ledger rows for the period ───────────────────────────────────────
    // TEAM / GLOBAL / LOYALTY → keyed by periodYearMonth.
    // REFERRAL → real-time, join via source order delivered_at.
    const [monthlyRows, referralRows] = await Promise.all([
      this.ledger.find({
        where: {
          periodYearMonth: yearMonth,
          status: CommissionLedgerStatus.CREDITED,
        },
      }),
      this.ledger
        .createQueryBuilder('c')
        .innerJoin(Order, 'o', 'o.id = c.source_order_id')
        .where('c.type = :type', { type: CommissionType.REFERRAL })
        .andWhere('c.status = :status', { status: CommissionLedgerStatus.CREDITED })
        .andWhere('o.delivered_at >= :start', { start })
        .andWhere('o.delivered_at < :end', { end })
        .getMany(),
    ]);

    const allRows = [...referralRows, ...monthlyRows];

    // ── Lookup maps ───────────────────────────────────────────────────────────
    const allUsers = await this.users.find();
    const userById = new Map(allUsers.map((u) => [u.id, u]));

    // Fetch all orders referenced by referral entries in one query
    const referralOrderIds = [
      ...new Set(referralRows.map((r) => r.sourceOrderId).filter(Boolean) as string[]),
    ];
    const orderById = new Map<string, Order>();
    if (referralOrderIds.length > 0) {
      const orders = await this.orders
        .createQueryBuilder('o')
        .whereInIds(referralOrderIds)
        .getMany();
      for (const o of orders) orderById.set(o.id, o);
    }

    // Rank name lookup from default configs (no DB call needed)
    const rankName = (rank: number): string =>
      DEFAULT_RANK_CONFIGS.find((r) => r.rank === rank)?.name ?? `Rank ${rank}`;

    // ── Global fund config ────────────────────────────────────────────────────
    const globalFundPercent = await this.financeConfig.getGlobalFundPercent();
    const globalPoolPerTier = Number((gmv * globalFundPercent).toFixed(2));

    // ── Group by type ─────────────────────────────────────────────────────────
    const byType = new Map<CommissionType, CommissionLedger[]>();
    for (const row of allRows) {
      const list = byType.get(row.type) ?? [];
      list.push(row);
      byType.set(row.type, list);
    }

    // ── Builder: Referral entries ─────────────────────────────────────────────
    const buildReferralUserBreakdown = (
      rows: CommissionLedger[],
    ): CommissionUserRow<ReferralCommissionEntry>[] => {
      const byUser = new Map<string, CommissionLedger[]>();
      for (const r of rows) {
        const list = byUser.get(r.beneficiaryUserId) ?? [];
        list.push(r);
        byUser.set(r.beneficiaryUserId, list);
      }
      return Array.from(byUser.entries())
        .map(([userId, ledgers]) => {
          const u = userById.get(userId);
          const totalPayout = ledgers.reduce((s, l) => s + Number(l.payoutAmount), 0);
          const entries: ReferralCommissionEntry[] = ledgers.map((l) => {
            const order = l.sourceOrderId ? orderById.get(l.sourceOrderId) : undefined;
            const buyer = order ? userById.get(order.buyerId) : undefined;
            return {
              ledgerId: l.id,
              payoutAmount: Number(l.payoutAmount).toFixed(2),
              baseAmount: Number(l.baseAmount).toFixed(2),
              ratePercent: Number(l.ratePercent).toFixed(4),
              sourceOrderId: l.sourceOrderId ?? null,
              orderCode: order?.code ?? null,
              orderTotal: order ? Number(order.subtotal).toFixed(2) : null,
              deliveredAt: order?.deliveredAt ?? null,
              buyerId: order?.buyerId ?? l.sourceBuyerId ?? null,
              buyerEmail: buyer?.email ?? null,
              buyerFullName: buyer?.fullName ?? null,
              creditedAt: l.creditedAt,
            };
          });
          entries.sort(
            (a, b) => (a.deliveredAt?.getTime() ?? 0) - (b.deliveredAt?.getTime() ?? 0),
          );
          return {
            userId,
            email: u?.email ?? '',
            fullName: u?.fullName ?? null,
            mlmRank: ledgers[0]?.beneficiaryRank ?? u?.mlmRank ?? 0,
            rankName: rankName(ledgers[0]?.beneficiaryRank ?? u?.mlmRank ?? 0),
            totalPayout: totalPayout.toFixed(2),
            entries,
          };
        })
        .sort((a, b) => Number(b.totalPayout) - Number(a.totalPayout));
    };

    // ── Builder: Team entries — flatten differential fields ───────────────────
    const buildTeamUserBreakdown = (
      rows: CommissionLedger[],
    ): CommissionUserRow<TeamCommissionEntry>[] => {
      const byUser = new Map<string, CommissionLedger[]>();
      for (const r of rows) {
        const list = byUser.get(r.beneficiaryUserId) ?? [];
        list.push(r);
        byUser.set(r.beneficiaryUserId, list);
      }
      return Array.from(byUser.entries())
        .map(([userId, ledgers]) => {
          const u = userById.get(userId);
          const rank = ledgers[0]?.beneficiaryRank ?? u?.mlmRank ?? 0;
          const totalPayout = ledgers.reduce((s, l) => s + Number(l.payoutAmount), 0);
          const entries: TeamCommissionEntry[] = ledgers.map((l) => {
            const ratePercent = Number(l.ratePercent); // = differential * 100
            const chainRanks = (l.meta?.chainRanks as number[] | undefined) ?? [];
            const differential = Number(l.meta?.differential ?? ratePercent / 100);
            // teamPercent = paidPercent + maxBelow
            // differential = teamPercent - maxBelow  →  maxBelow = teamPercent - differential
            const teamPct = DEFAULT_RANK_CONFIGS.find((r) => r.rank === rank);
            const teamPercent = teamPct ? Number(teamPct.teamPercent) : ratePercent;
            const maxBelow = Number((teamPercent - ratePercent).toFixed(4));
            const chainNodes = chainRanks.map((r, i) => ({
              userId: '', // not stored per-node; index only
              mlmRank: r,
              teamPercent: Number(
                DEFAULT_RANK_CONFIGS.find((cfg) => cfg.rank === r)?.teamPercent ?? 0,
              ),
              _index: i,
            }));
            return {
              ledgerId: l.id,
              payoutAmount: Number(l.payoutAmount).toFixed(2),
              baseAmount: Number(l.baseAmount).toFixed(2),
              teamPercent: teamPercent.toFixed(4),
              maxBelow: maxBelow.toFixed(4),
              paidPercent: ratePercent.toFixed(4),
              chainNodes: chainNodes.map(({ _index: _, ...rest }) => rest),
              branchRootUserId: l.branchRootUserId ?? null,
              creditedAt: l.creditedAt,
            };
          });
          return {
            userId,
            email: u?.email ?? '',
            fullName: u?.fullName ?? null,
            mlmRank: rank,
            rankName: rankName(rank),
            totalPayout: totalPayout.toFixed(2),
            entries,
          };
        })
        .sort((a, b) => Number(b.totalPayout) - Number(a.totalPayout));
    };

    // ── Builder: Generic (Global / Loyalty) ───────────────────────────────────
    const buildGenericUserBreakdown = (
      rows: CommissionLedger[],
    ): CommissionUserRow<GenericCommissionEntry>[] => {
      const byUser = new Map<string, CommissionLedger[]>();
      for (const r of rows) {
        const list = byUser.get(r.beneficiaryUserId) ?? [];
        list.push(r);
        byUser.set(r.beneficiaryUserId, list);
      }
      return Array.from(byUser.entries())
        .map(([userId, ledgers]) => {
          const u = userById.get(userId);
          const rank = ledgers[0]?.beneficiaryRank ?? u?.mlmRank ?? 0;
          const totalPayout = ledgers.reduce((s, l) => s + Number(l.payoutAmount), 0);
          return {
            userId,
            email: u?.email ?? '',
            fullName: u?.fullName ?? null,
            mlmRank: rank,
            rankName: rankName(rank),
            totalPayout: totalPayout.toFixed(2),
            entries: ledgers.map((l) => ({
              ledgerId: l.id,
              payoutAmount: Number(l.payoutAmount).toFixed(2),
              baseAmount: Number(l.baseAmount).toFixed(2),
              ratePercent: Number(l.ratePercent).toFixed(4),
              meta: l.meta,
              creditedAt: l.creditedAt,
            })),
          };
        })
        .sort((a, b) => Number(b.totalPayout) - Number(a.totalPayout));
    };

    // ── Global fund tier breakdown ────────────────────────────────────────────
    const globalRows = byType.get(CommissionType.GLOBAL) ?? [];
    const byTier = new Map<number, CommissionLedger[]>();
    for (const r of globalRows) {
      const tier = typeof r.meta?.tier === 'number' ? r.meta.tier : Number(r.meta?.tier);
      if (!Number.isFinite(tier)) continue;
      const list = byTier.get(tier) ?? [];
      list.push(r);
      byTier.set(tier, list);
    }
    const batchSettled = globalRows.some((r) => {
      const t = r.meta?.tier;
      return typeof t === 'number' || (typeof t === 'string' && t !== '');
    });

    const globalTierBreakdown: GlobalFundTierReport[] = GLOBAL_FUND_TIERS.map((tier) => {
      const tierRows = byTier.get(tier) ?? [];
      const paidTotal = tierRows.reduce((s, r) => s + Number(r.payoutAmount), 0);
      let status: 'PAID' | 'COMPANY_KEPT' | 'NOT_RUN';
      if (tierRows.length > 0) {
        status = 'PAID';
      } else if (batchSettled) {
        status = 'COMPANY_KEPT';
      } else {
        status = 'NOT_RUN';
      }
      const companyKept = status === 'COMPANY_KEPT' ? globalPoolPerTier : 0;
      return {
        tier,
        poolAmount: globalPoolPerTier.toFixed(2),
        status,
        eligibleCount:
          tierRows.length > 0
            ? (typeof tierRows[0]?.meta?.eligible === 'number'
                ? tierRows[0].meta.eligible
                : tierRows.length)
            : allUsers.filter((u) => u.mlmRank >= tier).length,
        paidTotal: paidTotal.toFixed(2),
        companyKept: companyKept.toFixed(2),
        users: buildGenericUserBreakdown(tierRows),
      };
    });

    // ── KPI ───────────────────────────────────────────────────────────────────
    const grandTotal = allRows.reduce((s, r) => s + Number(r.payoutAmount), 0);
    const companyKeptTotal = globalTierBreakdown.reduce(
      (s, t) => s + Number(t.companyKept),
      0,
    );
    const hasBatchRows = monthlyRows.some(
      (r) =>
        r.type === CommissionType.TEAM ||
        r.type === CommissionType.GLOBAL ||
        r.type === CommissionType.LOYALTY,
    );
    const batchStatus: CommissionReportKpi['batchStatus'] =
      gmv <= 0 ? 'NO_VOLUME' : hasBatchRows ? 'COMPLETED' : 'NOT_RUN';

    const kpi: CommissionReportKpi = {
      commissionToGmvPercent: gmv > 0 ? ((grandTotal / gmv) * 100).toFixed(4) : '0.0000',
      totalEntries: allRows.length,
      totalRecipients: new Set(allRows.map((r) => r.beneficiaryUserId)).size,
      companyKeptTotal: companyKeptTotal.toFixed(2),
      batchStatus,
      generatedAt: new Date(),
    };

    return {
      yearMonth,
      gmv: gmv.toFixed(2),
      deliveredOrderCount,
      globalFundPercent: globalFundPercent * 100,
      globalPoolPerTier: globalPoolPerTier.toFixed(2),
      grandTotalPayout: grandTotal.toFixed(2),
      kpi,
      referral: {
        type: CommissionType.REFERRAL,
        recipientCount: new Set(referralRows.map((r) => r.beneficiaryUserId)).size,
        totalPayout: referralRows.reduce((s, r) => s + Number(r.payoutAmount), 0).toFixed(2),
        users: buildReferralUserBreakdown(referralRows),
      },
      team: {
        type: CommissionType.TEAM,
        recipientCount: new Set(
          (byType.get(CommissionType.TEAM) ?? []).map((r) => r.beneficiaryUserId),
        ).size,
        totalPayout: (byType.get(CommissionType.TEAM) ?? [])
          .reduce((s, r) => s + Number(r.payoutAmount), 0)
          .toFixed(2),
        users: buildTeamUserBreakdown(byType.get(CommissionType.TEAM) ?? []),
      },
      global: {
        type: CommissionType.GLOBAL,
        recipientCount: new Set(globalRows.map((r) => r.beneficiaryUserId)).size,
        totalPayout: globalRows.reduce((s, r) => s + Number(r.payoutAmount), 0).toFixed(2),
        users: buildGenericUserBreakdown(globalRows),
        tiers: globalTierBreakdown,
      },
      loyalty: {
        type: CommissionType.LOYALTY,
        recipientCount: new Set(
          (byType.get(CommissionType.LOYALTY) ?? []).map((r) => r.beneficiaryUserId),
        ).size,
        totalPayout: (byType.get(CommissionType.LOYALTY) ?? [])
          .reduce((s, r) => s + Number(r.payoutAmount), 0)
          .toFixed(2),
        users: buildGenericUserBreakdown(byType.get(CommissionType.LOYALTY) ?? []),
      },
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Loyalty history per user — for admin drill-down
  // ─────────────────────────────────────────────────────────────────────────

  async getLoyaltyHistory(
    userId: string,
    monthsBack = 13,
  ): Promise<LoyaltyHistoryReport> {
    const user = await this.usersService.findById(userId);
    if (!user) throw new Error(`User ${userId} not found`);

    const limit = Math.min(Math.max(monthsBack, 1), 36);

    // Pull snapshots for this user, ordered newest first
    const snaps = await this.snapshots
      .createQueryBuilder('s')
      .where('s.user_id = :userId', { userId })
      .orderBy('s.year_month', 'DESC')
      .limit(limit)
      .getMany();

    // Rebuild streak month by month (oldest → newest)
    const sorted = [...snaps].reverse();
    let streak = 0;
    const months: LoyaltyMonthRow[] = sorted.map((s) => {
      const personalPv = Number(s.personalPv);
      const qualified = personalPv >= LOYALTY_MONTHLY_THRESHOLD_TWD;
      if (qualified) {
        streak += 1;
      } else {
        streak = 0;
      }
      return {
        yearMonth: s.yearMonth,
        personalPv: personalPv.toFixed(2),
        qualified,
        streakAfter: streak,
        status: qualified ? 'QUALIFIED' : 'RESET',
      };
    });

    // Return newest first for UI display
    months.reverse();

    // Loyalty bonus entries (all time for this user, limited to recent window)
    const oldestMonth = sorted[0]?.yearMonth ?? '';
    const loyaltyEntries = oldestMonth
      ? await this.ledger.find({
          where: {
            beneficiaryUserId: userId,
            type: CommissionType.LOYALTY,
            status: CommissionLedgerStatus.CREDITED,
          },
          order: { creditedAt: 'DESC' },
        })
      : [];

    const rankName = (rank: number): string =>
      DEFAULT_RANK_CONFIGS.find((r) => r.rank === rank)?.name ?? `Rank ${rank}`;

    return {
      userId,
      email: user.email,
      fullName: user.fullName,
      mlmRank: user.mlmRank,
      rankName: rankName(user.mlmRank),
      currentStreak: user.consecutiveQualifyingMonths,
      months,
      bonusEntries: loyaltyEntries.map((l) => ({
        ledgerId: l.id,
        payoutAmount: Number(l.payoutAmount).toFixed(2),
        baseAmount: Number(l.baseAmount).toFixed(2),
        ratePercent: Number(l.ratePercent).toFixed(4),
        meta: l.meta,
        creditedAt: l.creditedAt,
      })),
    };
  }


  async payGlobalFunds(yearMonth: string): Promise<void> {
    const { start, end } = monthRangeUtc(yearMonth);
    const row = await this.orders
      .createQueryBuilder('o')
      .select('COALESCE(SUM(o.subtotal),0)', 'gmv')
      .where('o.status = :status', { status: OrderStatus.DELIVERED })
      .andWhere('o.delivered_at >= :start', { start })
      .andWhere('o.delivered_at < :end', { end })
      .getRawOne<{ gmv: string }>();
    const gmv = Number(row?.gmv ?? 0);
    if (gmv <= 0) return;

    const globalFundPercent = await this.financeConfig.getGlobalFundPercent();
    const fundAmount = Number((gmv * globalFundPercent).toFixed(2));
    const tiers = [5, 6, 7, 10] as const;
    const users = await this.users.find();

    for (const tier of tiers) {
      const eligible = users.filter((u) => u.mlmRank >= tier);
      if (eligible.length === 0) {
        // Company keeps — no credit
        continue;
      }
      const share = Number((fundAmount / eligible.length).toFixed(2));
      if (share <= 0) continue;
      for (const u of eligible) {
        await this.commissions.creditIdempotent({
          type: CommissionType.GLOBAL,
          beneficiaryUserId: u.id,
          beneficiaryRank: u.mlmRank,
          payoutAmount: share,
          baseAmount: fundAmount,
          ratePercent: globalFundPercent * 100,
          idempotencyKey: `GLOBAL:${yearMonth}:${tier}:${u.id}`,
          periodYearMonth: yearMonth,
          meta: { tier, gmv, fundAmount, eligible: eligible.length },
        });
      }
    }
  }
}
