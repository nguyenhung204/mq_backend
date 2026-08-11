import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  CommissionLedgerStatus,
  CommissionType,
  LOYALTY_MONTHLY_THRESHOLD_TWD,
} from '../../common/constants/commission.constants';
import { OrderStatus } from '../../common/constants/order-status';
import { FinanceConfigService } from '../finance/config/finance-config.service';
import { MlmRankConfigService } from '../mlm/mlm-rank-config.service';
import { Order } from '../orders/entities/order.entity';
import { User } from '../users/entities/user.entity';
import { UsersService } from '../users/users.service';
import { CommissionLedger } from './entities/commission-ledger.entity';
import { MonthlyVolumeSnapshot } from './entities/monthly-volume-snapshot.entity';
import { GlobalFundSettlement } from './entities/settlement-batch.entity';
import {
  CommissionReport,
  CommissionReportKpi,
  CommissionTypeSummary,
  CommissionUserRow,
  GenericCommissionEntry,
  GlobalFundTierReport,
  LoyaltyHistoryReport,
  LoyaltyMonthRow,
  ReferralCommissionEntry,
  TeamCommissionEntry,
} from './dto/commission-report.types';

const FALLBACK_GLOBAL_FUND_TIERS = [5, 6, 7, 8, 9, 10];

function monthRangeUtc(yearMonth: string): { start: Date; end: Date } {
  const [y, m] = yearMonth.split('-').map(Number);
  return {
    start: new Date(Date.UTC(y, m - 1, 1, 0, 0, 0)),
    end: new Date(Date.UTC(y, m, 1, 0, 0, 0)),
  };
}

@Injectable()
export class CommissionReportService {
  constructor(
    @InjectRepository(Order)
    private readonly orders: Repository<Order>,
    @InjectRepository(User)
    private readonly users: Repository<User>,
    @InjectRepository(CommissionLedger)
    private readonly ledger: Repository<CommissionLedger>,
    @InjectRepository(MonthlyVolumeSnapshot)
    private readonly snapshots: Repository<MonthlyVolumeSnapshot>,
    @InjectRepository(GlobalFundSettlement)
    private readonly globalSettlements: Repository<GlobalFundSettlement>,
    private readonly usersService: UsersService,
    private readonly financeConfig: FinanceConfigService,
    private readonly rankConfig: MlmRankConfigService,
  ) {}

  // ─────────────────────────────────────────────────────────────────────────
  // Public: full commission report for a given yearMonth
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

    // ── Ledger rows ───────────────────────────────────────────────────────────
    // TEAM / GLOBAL / LOYALTY → periodYearMonth.
    // REFERRAL → real-time, matched via source order delivered_at.
    const [monthlyRows, referralRows] = await Promise.all([
      this.ledger.find({
        where: { periodYearMonth: yearMonth, status: CommissionLedgerStatus.CREDITED },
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

    const referralOrderIds = [
      ...new Set(
        referralRows.map((r) => r.sourceOrderId).filter(Boolean) as string[],
      ),
    ];
    const orderById = new Map<string, Order>();
    if (referralOrderIds.length > 0) {
      const fetched = await this.orders
        .createQueryBuilder('o')
        .whereInIds(referralOrderIds)
        .getMany();
      for (const o of fetched) orderById.set(o.id, o);
    }

    // ── Global fund config ────────────────────────────────────────────────────
    const globalFundPercent = await this.financeConfig.getGlobalFundPercent();
    const globalPoolPerTier = Number((gmv * globalFundPercent).toFixed(2));
    const globalFundTiers = await this.rankConfig.getGlobalFundTiers();

    // ── Group by type ─────────────────────────────────────────────────────────
    const byType = new Map<CommissionType, CommissionLedger[]>();
    for (const row of allRows) {
      const list = byType.get(row.type) ?? [];
      list.push(row);
      byType.set(row.type, list);
    }

    // ── Global tier breakdown (COMPANY_KEPT only from settlement records) ─────
    const globalRows = byType.get(CommissionType.GLOBAL) ?? [];
    const settlements = await this.globalSettlements.find({
      where: { periodYearMonth: yearMonth },
    });
    const settlementByTier = new Map(settlements.map((s) => [s.tier, s]));
    const byTier = new Map<number, CommissionLedger[]>();
    for (const r of globalRows) {
      const tier =
        typeof r.meta?.tier === 'number' ? r.meta.tier : Number(r.meta?.tier);
      if (!Number.isFinite(tier)) continue;
      const list = byTier.get(tier) ?? [];
      list.push(r);
      byTier.set(tier, list);
    }
    const globalTierBreakdown: GlobalFundTierReport[] = (globalFundTiers.length > 0 ? globalFundTiers : FALLBACK_GLOBAL_FUND_TIERS).map(
      (tier) => {
        const tierRows = byTier.get(tier) ?? [];
        const settlement = settlementByTier.get(tier);
        const paidTotal = tierRows.reduce(
          (s, r) => s + Number(r.payoutAmount),
          0,
        );
        let status: GlobalFundTierReport['status'];
        if (settlement?.status === 'COMPANY_KEPT') {
          status = 'COMPANY_KEPT';
        } else if (tierRows.length > 0 || settlement?.status === 'PAID') {
          status = 'PAID';
        } else {
          status = 'NOT_RUN';
        }
        const companyKept =
          status === 'COMPANY_KEPT'
            ? Number(settlement?.poolAmount ?? globalPoolPerTier)
            : 0;
        return {
          tier,
          poolAmount: globalPoolPerTier.toFixed(2),
          status,
          eligibleCount:
            settlement?.eligibleCount ??
            (tierRows.length > 0
              ? typeof tierRows[0]?.meta?.eligible === 'number'
                ? tierRows[0].meta.eligible
                : tierRows.length
              : allUsers.filter((u) => u.mlmRank >= tier).length),
          paidTotal:
            settlement?.paidTotal ?? paidTotal.toFixed(2),
          companyKept: companyKept.toFixed(2),
          users: this.buildGenericBreakdown(tierRows, userById),
        };
      },
    );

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
      commissionToGmvPercent:
        gmv > 0 ? ((grandTotal / gmv) * 100).toFixed(4) : '0.0000',
      totalEntries: allRows.length,
      totalRecipients: new Set(allRows.map((r) => r.beneficiaryUserId)).size,
      companyKeptTotal: companyKeptTotal.toFixed(2),
      batchStatus,
      generatedAt: new Date(),
    };

    // ── Assemble ──────────────────────────────────────────────────────────────
    const teamRows = byType.get(CommissionType.TEAM) ?? [];
    const loyaltyRows = byType.get(CommissionType.LOYALTY) ?? [];

    return {
      yearMonth,
      gmv: gmv.toFixed(2),
      deliveredOrderCount,
      globalFundPercent: globalFundPercent * 100,
      globalPoolPerTier: globalPoolPerTier.toFixed(2),
      grandTotalPayout: grandTotal.toFixed(2),
      kpi,
      referral: this.buildTypeSummary(
        CommissionType.REFERRAL,
        referralRows,
        this.buildReferralBreakdown(referralRows, userById, orderById),
      ),
      team: this.buildTypeSummary(
        CommissionType.TEAM,
        teamRows,
        this.buildTeamBreakdown(teamRows, userById),
      ),
      global: {
        ...this.buildTypeSummary(
          CommissionType.GLOBAL,
          globalRows,
          this.buildGenericBreakdown(globalRows, userById),
        ),
        tiers: globalTierBreakdown,
      },
      loyalty: this.buildTypeSummary(
        CommissionType.LOYALTY,
        loyaltyRows,
        this.buildGenericBreakdown(loyaltyRows, userById),
      ),
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Public: loyalty history drill-down for a single user
  // ─────────────────────────────────────────────────────────────────────────

  async getLoyaltyHistory(
    userId: string,
    monthsBack = 13,
  ): Promise<LoyaltyHistoryReport> {
    const user = await this.usersService.findById(userId);
    if (!user) throw new Error(`User ${userId} not found`);

    const limit = Math.min(Math.max(monthsBack, 1), 36);

    const snaps = await this.snapshots
      .createQueryBuilder('s')
      .where('s.user_id = :userId', { userId })
      .orderBy('s.year_month', 'DESC')
      .limit(limit)
      .getMany();

    // Rebuild streak oldest → newest
    const sorted = [...snaps].reverse();
    let streak = 0;
    const months: LoyaltyMonthRow[] = sorted.map((s) => {
      const personalPv = Number(s.personalPv);
      const qualified = personalPv >= LOYALTY_MONTHLY_THRESHOLD_TWD;
      streak = qualified ? streak + 1 : 0;
      return {
        yearMonth: s.yearMonth,
        personalPv: personalPv.toFixed(2),
        qualified,
        streakAfter: streak,
        status: qualified ? 'QUALIFIED' : 'RESET',
      };
    });
    months.reverse(); // newest first for UI

    const loyaltyEntries = await this.ledger.find({
      where: {
        beneficiaryUserId: userId,
        type: CommissionType.LOYALTY,
        status: CommissionLedgerStatus.CREDITED,
      },
      order: { creditedAt: 'DESC' },
    });

    return {
      userId,
      email: user.email,
      fullName: user.fullName,
      mlmRank: user.mlmRank,
      rankName: this.rankName(user.mlmRank),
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

  // ─────────────────────────────────────────────────────────────────────────
  // Private helpers
  // ─────────────────────────────────────────────────────────────────────────

  private rankName(rank: number): string {
    return (
      DEFAULT_RANK_CONFIGS.find((r) => r.rank === rank)?.name ?? `Rank ${rank}`
    );
  }

  private buildTypeSummary<E>(
    type: CommissionType,
    rows: CommissionLedger[],
    users: CommissionUserRow<E>[],
  ): CommissionTypeSummary<E> {
    return {
      type,
      recipientCount: new Set(rows.map((r) => r.beneficiaryUserId)).size,
      totalPayout: rows
        .reduce((s, r) => s + Number(r.payoutAmount), 0)
        .toFixed(2),
      users,
    };
  }

  private buildReferralBreakdown(
    rows: CommissionLedger[],
    userById: Map<string, User>,
    orderById: Map<string, Order>,
  ): CommissionUserRow<ReferralCommissionEntry>[] {
    const byUser = this.groupByUser(rows);
    return Array.from(byUser.entries())
      .map(([userId, ledgers]) => {
        const u = userById.get(userId);
        const rank = ledgers[0]?.beneficiaryRank ?? u?.mlmRank ?? 0;
        const totalPayout = ledgers.reduce(
          (s, l) => s + Number(l.payoutAmount),
          0,
        );
        const entries: ReferralCommissionEntry[] = ledgers
          .map((l) => {
            const order = l.sourceOrderId
              ? orderById.get(l.sourceOrderId)
              : undefined;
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
          })
          .sort(
            (a, b) =>
              (a.deliveredAt?.getTime() ?? 0) - (b.deliveredAt?.getTime() ?? 0),
          );
        return {
          userId,
          email: u?.email ?? '',
          fullName: u?.fullName ?? null,
          mlmRank: rank,
          rankName: this.rankName(rank),
          totalPayout: totalPayout.toFixed(2),
          entries,
        };
      })
      .sort((a, b) => Number(b.totalPayout) - Number(a.totalPayout));
  }

  private buildTeamBreakdown(
    rows: CommissionLedger[],
    userById: Map<string, User>,
  ): CommissionUserRow<TeamCommissionEntry>[] {
    const byUser = this.groupByUser(rows);
    return Array.from(byUser.entries())
      .map(([userId, ledgers]) => {
        const u = userById.get(userId);
        const rank = ledgers[0]?.beneficiaryRank ?? u?.mlmRank ?? 0;
        const rankCfg = DEFAULT_RANK_CONFIGS.find((r) => r.rank === rank);
        const totalPayout = ledgers.reduce(
          (s, l) => s + Number(l.payoutAmount),
          0,
        );
        const entries: TeamCommissionEntry[] = ledgers.map((l) => {
          const paidPercent = Number(l.ratePercent); // differential * 100
          const teamPercent = rankCfg ? Number(rankCfg.teamPercent) : paidPercent;
          const maxBelow = Number((teamPercent - paidPercent).toFixed(4));
          const chainRanks =
            (l.meta?.chainRanks as number[] | undefined) ?? [];
          return {
            ledgerId: l.id,
            payoutAmount: Number(l.payoutAmount).toFixed(2),
            baseAmount: Number(l.baseAmount).toFixed(2),
            teamPercent: teamPercent.toFixed(4),
            maxBelow: maxBelow.toFixed(4),
            paidPercent: paidPercent.toFixed(4),
            chainNodes: chainRanks.map((r) => ({
              mlmRank: r,
              teamPercent: Number(
                DEFAULT_RANK_CONFIGS.find((cfg) => cfg.rank === r)
                  ?.teamPercent ?? 0,
              ),
            })),
            branchRootUserId: l.branchRootUserId ?? null,
            creditedAt: l.creditedAt,
          };
        });
        return {
          userId,
          email: u?.email ?? '',
          fullName: u?.fullName ?? null,
          mlmRank: rank,
          rankName: this.rankName(rank),
          totalPayout: totalPayout.toFixed(2),
          entries,
        };
      })
      .sort((a, b) => Number(b.totalPayout) - Number(a.totalPayout));
  }

  private buildGenericBreakdown(
    rows: CommissionLedger[],
    userById: Map<string, User>,
  ): CommissionUserRow<GenericCommissionEntry>[] {
    const byUser = this.groupByUser(rows);
    return Array.from(byUser.entries())
      .map(([userId, ledgers]) => {
        const u = userById.get(userId);
        const rank = ledgers[0]?.beneficiaryRank ?? u?.mlmRank ?? 0;
        const totalPayout = ledgers.reduce(
          (s, l) => s + Number(l.payoutAmount),
          0,
        );
        return {
          userId,
          email: u?.email ?? '',
          fullName: u?.fullName ?? null,
          mlmRank: rank,
          rankName: this.rankName(rank),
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
  }

  /** Group ledger rows by beneficiaryUserId. */
  private groupByUser(
    rows: CommissionLedger[],
  ): Map<string, CommissionLedger[]> {
    const map = new Map<string, CommissionLedger[]>();
    for (const r of rows) {
      const list = map.get(r.beneficiaryUserId) ?? [];
      list.push(r);
      map.set(r.beneficiaryUserId, list);
    }
    return map;
  }
}
