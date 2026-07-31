import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import {
  CommissionLedgerStatus,
  CommissionType,
  LOYALTY_BONUS_USD,
  LOYALTY_MONTHLY_THRESHOLD_USD,
  LOYALTY_MONTHS_REQUIRED,
} from '../../common/constants/commission.constants';
import { NotificationType } from '../../common/constants/notification-type';
import { OrderStatus } from '../../common/constants/order-status';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MlmClosure } from '../mlm/entities/mlm-closure.entity';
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
      if (personal >= LOYALTY_MONTHLY_THRESHOLD_USD) {
        next += 1;
      } else {
        next = 0;
      }

      if (next >= LOYALTY_MONTHS_REQUIRED) {
        await this.commissions.creditIdempotent({
          type: CommissionType.LOYALTY,
          beneficiaryUserId: user.id,
          beneficiaryRank: user.mlmRank,
          payoutAmount: LOYALTY_BONUS_USD,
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
