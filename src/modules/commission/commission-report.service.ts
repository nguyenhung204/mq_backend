import { roundingAppliesSql } from '../accounting-export/commission-movement.sql';
import { fromCents } from './refund-reversal-math';
import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import {
  CommissionLedgerStatus,
  CommissionType,
  COMMISSION_POLICY_VERSION,
  LOYALTY_MONTHLY_THRESHOLD_TWD,
} from '../../common/constants/commission.constants';
import { OrderStatus } from '../../common/constants/order-status';
import { FinanceConfigService } from '../finance/config/finance-config.service';
import { MlmRankConfigService, DEFAULT_RANK_CONFIGS } from '../mlm/mlm-rank-config.service';
import { Order } from '../orders/entities/order.entity';
import { SettingsService } from '../settings/settings.service';
import { User } from '../users/entities/user.entity';
import { CommissionLedger } from './entities/commission-ledger.entity';
import { mulFloorMoney } from './money-alloc';
import { QUARTERLY_GLOBAL_POLICY_KEY } from './quarterly-global-fund.job';
import { QuarterlyFxLock } from './entities/quarterly-fx-lock.entity';
import { GlobalFundSettlement } from './entities/settlement-batch.entity';
import {
  CommissionReport,
  CommissionReportKpi,
  CommissionTypeSummary,
  CommissionUserRow,
  GenericCommissionEntry,
  GlobalFundTierReport,
  LoyaltyCommissionEntry,
  LoyaltyHistoryReport,
  LoyaltyMonthRow,
  ReferralCommissionEntry,
  SettlementRank,
  summarizePendingByType,
  TeamCommissionEntry,
} from './dto/commission-report.types';

import { loyaltyStartMonth, nextYearMonth } from './loyalty-bonus';
import {
  listYearMonthsSettlement,
  monthRangeSettlement,
  periodKeyFromYearMonth,
  quarterRangeSettlement,
} from './settlement-time';

const FALLBACK_GLOBAL_FUND_TIERS = [5, 6, 7, 8, 9, 10];

/** Keep in sync with MonthlyCommissionJob (SETTLEMENT_POLICY_KEY is module-private). */
const MONTHLY_POLICY_KEY = 'monthly-commission-v1';

/**
 * MQ-01: the volume of a period whose batch is COMPLETED does not take a manual order that was recorded (delivered)
 * afterwards. `period` names the pair of query parameters (:month/:monthPolicy or :quarter/:quarterPolicy).
 */
const notBackDatedAfterClose = (period: 'month' | 'quarter') =>
  `(o.manual_recorded_at IS NULL OR NOT EXISTS (SELECT 1 FROM settlement_batches b WHERE b.status = 'COMPLETED'
      AND b.period_year_month = :${period} AND b.policy_key = :${period}Policy AND b.updated_at < o.manual_recorded_at))`;

@Injectable()
export class CommissionReportService {
  constructor(
    @InjectRepository(Order)
    private readonly orders: Repository<Order>,
    @InjectRepository(User)
    private readonly users: Repository<User>,
    @InjectRepository(CommissionLedger)
    private readonly ledger: Repository<CommissionLedger>,
    @InjectRepository(GlobalFundSettlement)
    private readonly globalSettlements: Repository<GlobalFundSettlement>,
    @InjectRepository(QuarterlyFxLock)
    private readonly fxLocks: Repository<QuarterlyFxLock>,
    private readonly financeConfig: FinanceConfigService,
    private readonly rankConfig: MlmRankConfigService,
    private readonly settings: SettingsService,
  ) {}

  // ─────────────────────────────────────────────────────────────────────────
  // Public: full commission report for a given yearMonth
  // ─────────────────────────────────────────────────────────────────────────

  async getCommissionReport(yearMonth: string): Promise<CommissionReport> {
    const { start, end } = monthRangeSettlement(yearMonth);
    const globalPeriodKey = periodKeyFromYearMonth(yearMonth);
    const quarterRange = quarterRangeSettlement(globalPeriodKey);

    // ── GMV ──────────────────────────────────────────────────────────────────
    const gmvRow = await this.orders
      .createQueryBuilder('o')
      .select('COALESCE(SUM(o.subtotal), 0)', 'gmv')
      .addSelect('COUNT(*)', 'orderCount')
      .where('o.sales_eligible_at IS NOT NULL')
      .andWhere('o.status != :refunded', { refunded: OrderStatus.REFUNDED })
      .andWhere('o.sales_eligible_at >= :start', { start })
      .andWhere('o.sales_eligible_at < :end', { end })
      .andWhere(notBackDatedAfterClose('month'), { month: yearMonth, monthPolicy: MONTHLY_POLICY_KEY })
      .getRawOne<{ gmv: string; orderCount: string }>();

    const gmv = Number(gmvRow?.gmv ?? 0);
    const deliveredOrderCount = Number(gmvRow?.orderCount ?? 0);

    const globalGmvRow = await this.orders
      .createQueryBuilder('o')
      .select('COALESCE(SUM(o.subtotal), 0)', 'gmv')
      .addSelect('COUNT(*)', 'orderCount')
      .where('o.sales_eligible_at IS NOT NULL')
      .andWhere('o.status != :refunded', { refunded: OrderStatus.REFUNDED })
      .andWhere('o.sales_eligible_at >= :start', { start: quarterRange.start })
      .andWhere('o.sales_eligible_at < :end', { end: quarterRange.end })
      .andWhere(notBackDatedAfterClose('quarter'), {
        quarter: globalPeriodKey,
        quarterPolicy: QUARTERLY_GLOBAL_POLICY_KEY,
      })
      .getRawOne<{ gmv: string; orderCount: string }>();
    const globalGmv = Number(globalGmvRow?.gmv ?? 0);
    const globalOrderCount = Number(globalGmvRow?.orderCount ?? 0);

    // ── Ledger rows ───────────────────────────────────────────────────────────
    // TEAM → month. GLOBAL → quarter key (legacy monthly rows still match yearMonth).
    // REFERRAL → real-time, matched via source order sales_eligible_at.
    const [monthlyRows, referralRows, globalLedgerRows] = await Promise.all([
      this.ledger.find({
        where: { periodYearMonth: yearMonth, status: CommissionLedgerStatus.CREDITED },
      }),
      this.ledger
        .createQueryBuilder('c')
        .innerJoin(Order, 'o', 'o.id = c.source_order_id')
        .where('c.type = :type', { type: CommissionType.REFERRAL })
        .andWhere('c.status = :status', { status: CommissionLedgerStatus.CREDITED })
        .andWhere('o.sales_eligible_at IS NOT NULL')
        .andWhere('o.sales_eligible_at >= :start', { start })
        .andWhere('o.sales_eligible_at < :end', { end })
        .getMany(),
      this.ledger.find({
        where: {
          type: CommissionType.GLOBAL,
          status: CommissionLedgerStatus.CREDITED,
          periodYearMonth: In([globalPeriodKey, yearMonth]),
        },
      }),
    ]);

    // M4: held (PENDING) rows of the same period, reported separately.
    const [pendingMonthly, pendingReferral, pendingGlobal] = await Promise.all([
      this.ledger.find({
        where: { periodYearMonth: yearMonth, status: CommissionLedgerStatus.PENDING },
      }),
      this.ledger
        .createQueryBuilder('c')
        .innerJoin(Order, 'o', 'o.id = c.source_order_id')
        .where('c.type = :type', { type: CommissionType.REFERRAL })
        .andWhere('c.status = :status', { status: CommissionLedgerStatus.PENDING })
        .andWhere('o.sales_eligible_at IS NOT NULL')
        .andWhere('o.sales_eligible_at >= :start', { start })
        .andWhere('o.sales_eligible_at < :end', { end })
        .getMany(),
      this.ledger.find({
        where: {
          type: CommissionType.GLOBAL,
          status: CommissionLedgerStatus.PENDING,
          periodYearMonth: In([globalPeriodKey, yearMonth]),
        },
      }),
    ]);
    const pendingSummary = summarizePendingByType([
      ...pendingReferral,
      ...pendingMonthly.filter((r) => r.type !== CommissionType.GLOBAL),
      ...pendingGlobal,
    ]);

    // MQ-03: what truncation left with the company in this period (TWD of the bonuses, and parts of a point)
    const [diff]: Array<{ twd: string; points: string }> = await this.ledger.query(
      `SELECT COALESCE(SUM((cl.meta->'rounding'->>'diffTwdCents')::bigint), 0)::text AS twd,
              COALESCE(SUM((cl.meta->'rounding'->>'diffPointsCents')::bigint), 0)::text AS points
         FROM commission_ledger cl LEFT JOIN orders o ON o.id = cl.source_order_id
        WHERE ${roundingAppliesSql('cl', 'o')}
          AND ((cl.type = $1 AND o.sales_eligible_at >= $3 AND o.sales_eligible_at < $4)
            OR (cl.type NOT IN ($1, $2) AND cl.period_year_month = $5)
            OR (cl.type = $2 AND cl.period_year_month IN ($5, $6)))`,
      [CommissionType.REFERRAL, CommissionType.GLOBAL, start, end, yearMonth, globalPeriodKey],
    );

    const monthlyWithoutGlobal = monthlyRows.filter(
      (r) => r.type !== CommissionType.GLOBAL,
    );
    const allRows = [...referralRows, ...monthlyWithoutGlobal, ...globalLedgerRows];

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
    const globalPoolPerTier = mulFloorMoney(globalGmv, globalFundPercent);
    const globalFundTiers = await this.rankConfig.getGlobalFundTiers();

    // ── Group by type ─────────────────────────────────────────────────────────
    const byType = new Map<CommissionType, CommissionLedger[]>();
    for (const row of allRows) {
      const list = byType.get(row.type) ?? [];
      list.push(row);
      byType.set(row.type, list);
    }

    // MQ-08: while the bonus is off only rows it paid under the current rule are shown
    const loyaltyOn = await this.settings.get<boolean>('loyaltyBonusEnabled');
    const loyaltyRows = (byType.get(CommissionType.LOYALTY) ?? []).filter(
      (r) => loyaltyOn || Array.isArray(r.meta?.chainMonths),
    );
    const loyaltyOrderIds = loyaltyRows
      .map((r) => r.meta?.qualifyingOrderId)
      .filter((id): id is string => typeof id === 'string' && !orderById.has(id));
    if (loyaltyOrderIds.length > 0) {
      const fetched = await this.orders.findBy({ id: In(loyaltyOrderIds) });
      for (const o of fetched) orderById.set(o.id, o);
    }

    // ── Global tier breakdown (COMPANY_KEPT only from settlement records) ─────
    const globalRows = byType.get(CommissionType.GLOBAL) ?? [];
    const settlements = await this.globalSettlements.find({
      where: { periodYearMonth: In([globalPeriodKey, yearMonth]) },
    });
    const quarterlySettlements = settlements.filter(
      (s) => s.periodYearMonth === globalPeriodKey || s.periodKey === globalPeriodKey,
    );
    const settlementSource =
      quarterlySettlements.length > 0
        ? quarterlySettlements
        : settlements.filter((s) => s.periodYearMonth === yearMonth);
    const settlementByTier = new Map(settlementSource.map((s) => [s.tier, s]));
    const fxLock = await this.fxLocks.findOne({
      where: { periodKey: globalPeriodKey },
    });
    const globalFxAsOf =
      settlementSource.find((s) => s.fxAsOf)?.fxAsOf?.toISOString() ??
      fxLock?.asOf.toISOString() ??
      null;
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
    // Held (PENDING) rows also prove the batch ran (M4).
    const hasBatchRows = [...monthlyWithoutGlobal, ...pendingMonthly].some(
      (r) => r.type === CommissionType.TEAM || r.type === CommissionType.LOYALTY,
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

    return {
      yearMonth,
      globalPeriodKey,
      gmv: gmv.toFixed(2),
      deliveredOrderCount,
      globalGmv: globalGmv.toFixed(2),
      globalOrderCount,
      globalFxAsOf,
      globalFundPercent: globalFundPercent * 100,
      globalPoolPerTier: globalPoolPerTier.toFixed(2),
      grandTotalPayout: grandTotal.toFixed(2),
      roundingDifference: {
        twd: fromCents(BigInt(diff?.twd ?? 0)),
        points: fromCents(BigInt(diff?.points ?? 0)),
      },
      pendingAmount: pendingSummary.pendingAmount,
      pending: pendingSummary.pending,
      kpi,
      referral: this.buildTypeSummary(
        CommissionType.REFERRAL,
        referralRows,
        this.buildReferralBreakdown(referralRows, userById, orderById),
      ),
      team: {
        ...this.buildTypeSummary(
          CommissionType.TEAM,
          teamRows,
          this.buildTeamBreakdown(teamRows, userById),
        ),
        ranksUsed: await this.settlementRanks(yearMonth),
      },
      global: {
        ...this.buildTypeSummary(
          CommissionType.GLOBAL,
          globalRows,
          this.buildGenericBreakdown(globalRows, userById),
        ),
        tiers: globalTierBreakdown,
      },
      ...(loyaltyOn || loyaltyRows.length > 0
        ? {
            loyalty: this.buildTypeSummary(
              CommissionType.LOYALTY,
              loyaltyRows,
              this.buildLoyaltyBreakdown(loyaltyRows, userById, orderById),
            ),
          }
        : {}),
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Private helpers
  // ─────────────────────────────────────────────────────────────────────────

  // ─────────────────────────────────────────────────────────────────────────
  // Public: loyalty history drill-down for a single user
  // ─────────────────────────────────────────────────────────────────────────

  /** MQ-08: the months since the bonus was switched on, as the monthly job counts them, plus every bonus paid. */
  async getLoyaltyHistory(userId: string, monthsBack = 13): Promise<LoyaltyHistoryReport> {
    const user = await this.users.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException(`User ${userId} not found`);

    const limit = Math.min(Math.max(Math.trunc(monthsBack) || 13, 1), 36);
    const from = await loyaltyStartMonth(this.settings);
    const loyaltyEntries = await this.ledger.find({
      where: {
        beneficiaryUserId: userId,
        type: CommissionType.LOYALTY,
        status: In([CommissionLedgerStatus.CREDITED, CommissionLedgerStatus.PENDING]),
      },
      order: { createdAt: 'DESC' },
    });
    const paidMonths = new Set(loyaltyEntries.map((l) => l.periodYearMonth));

    const monthsOldest: LoyaltyMonthRow[] = [];
    let streak = 0;
    let lastQualified: string | null = null;
    const current = listYearMonthsSettlement(1)[0];
    if (from && from <= current) {
      const { start } = monthRangeSettlement(from);
      const orders = await this.orders
        .createQueryBuilder('o')
        .where('o.buyer_id = :buyerId', { buyerId: userId })
        .andWhere('o.status != :refunded', { refunded: OrderStatus.REFUNDED })
        .andWhere('o.sales_eligible_at >= :start', { start })
        .getMany();
      for (let yearMonth = from; yearMonth <= current; yearMonth = nextYearMonth(yearMonth)) {
        const range = monthRangeSettlement(yearMonth);
        const own = orders.filter((o) => o.salesEligibleAt! >= range.start && o.salesEligibleAt! < range.end);
        const best = own.reduce<Order | null>((a, o) => (!a || Number(o.subtotal) > Number(a.subtotal) ? o : a), null);
        const max = Number(best?.subtotal ?? 0);
        const qualified = max >= LOYALTY_MONTHLY_THRESHOLD_TWD;
        // the running month can still qualify, so it does not break the chain yet
        if (qualified) streak += 1;
        else if (yearMonth !== current) streak = 0;
        if (qualified) lastQualified = yearMonth;
        const streakAfter = streak;
        if (paidMonths.has(yearMonth)) streak = 0;
        monthsOldest.push({
          yearMonth,
          personalPv: own.reduce((a, o) => a + Number(o.subtotal), 0).toFixed(2),
          maxOrderAmount: max.toFixed(2),
          qualifyingOrderId: qualified ? best!.id : null,
          qualifyingOrderCode: qualified ? (best!.code ?? null) : null,
          deliveredOrderCount: own.length,
          qualified,
          streakAfter,
          status: qualified ? 'QUALIFIED' : own.length === 0 ? 'NO_DATA' : 'RESET',
          resetReason: qualified ? null : own.length === 0 ? 'no_delivered_orders' : 'below_max_order_threshold',
        });
      }
    }

    const orderIds = loyaltyEntries
      .map((l) => l.meta?.qualifyingOrderId)
      .filter((id): id is string => typeof id === 'string');
    const orderById = new Map<string, Order>();
    if (orderIds.length > 0) {
      for (const o of await this.orders.findBy({ id: In(orderIds) })) orderById.set(o.id, o);
    }

    return {
      enabled: from !== null,
      countingFromMonth: from,
      userId,
      email: user.email,
      fullName: user.fullName,
      mlmRank: user.mlmRank,
      rankName: this.rankName(user.mlmRank),
      currentStreak: streak,
      lastLoyaltyQualifiedMonth: lastQualified,
      completedCycles: loyaltyEntries.filter((l) => l.status === CommissionLedgerStatus.CREDITED).length,
      qualifyRule: 'MAX_SINGLE_ORDER',
      thresholdTwd: LOYALTY_MONTHLY_THRESHOLD_TWD,
      months: monthsOldest.slice(-limit).reverse(),
      bonusEntries: loyaltyEntries.map((l) => this.mapLoyaltyEntry(l, orderById)),
    };
  }

  private rankName(rank: number): string {
    return (
      DEFAULT_RANK_CONFIGS.find((r) => r.rank === rank)?.name ?? `Rank ${rank}`
    );
  }

  /** Everyone whose own or downline purchases entered the month, with the stored rank (none before MQ-09). */
  private async settlementRanks(yearMonth: string): Promise<SettlementRank[]> {
    const rows: Array<{ userId: string; email: string; fullName: string | null; mlmRank: number }> =
      await this.ledger.manager.query(
        `SELECT s.user_id AS "userId", u.email, u.full_name AS "fullName", s.mlm_rank AS "mlmRank"
           FROM monthly_volume_snapshots s JOIN users u ON u.id = s.user_id
          WHERE s.year_month = $1 AND s.mlm_rank IS NOT NULL AND (s.personal_pv > 0 OR s.downline_pv > 0)
          ORDER BY s.mlm_rank DESC, u.email`,
        [yearMonth],
      );
    return rows.map((r) => ({ ...r, rankName: this.rankName(r.mlmRank) }));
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
            const meta = (l.meta ?? {}) as Record<string, unknown>;
            const joiningFromMeta =
              typeof meta.joiningOrderId === 'string'
                ? meta.joiningOrderId
                : null;
            const isJoining =
              meta.isJoining === true ||
              order?.isJoining === true ||
              (joiningFromMeta != null &&
                joiningFromMeta === (l.sourceOrderId ?? order?.id));
            const policyVersion =
              typeof meta.policyVersion === 'string'
                ? meta.policyVersion
                : isJoining
                  ? COMMISSION_POLICY_VERSION
                  : null;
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
              isJoining,
              joiningOrderId: joiningFromMeta ?? (isJoining ? l.sourceOrderId ?? null : null),
              policyVersion,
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
          const leafId =
            l.branchRootUserId ??
            (typeof l.meta?.leafUserId === 'string' ? l.meta.leafUserId : null);
          const leaf = leafId ? userById.get(leafId) : undefined;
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
            branchRootUserId: leafId,
            branchRootEmail: leaf?.email ?? null,
            branchRootFullName: leaf?.fullName ?? null,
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

  private buildLoyaltyBreakdown(
    rows: CommissionLedger[],
    userById: Map<string, User>,
    orderById: Map<string, Order>,
  ): CommissionUserRow<LoyaltyCommissionEntry>[] {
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
          entries: ledgers.map((l) => this.mapLoyaltyEntry(l, orderById)),
        };
      })
      .sort((a, b) => Number(b.totalPayout) - Number(a.totalPayout));
  }

  private mapLoyaltyEntry(
    l: CommissionLedger,
    orderById: Map<string, Order>,
  ): LoyaltyCommissionEntry {
    const meta = (l.meta ?? {}) as Record<string, unknown>;
    const qualifyingOrderId =
      typeof meta.qualifyingOrderId === 'string' ? meta.qualifyingOrderId : null;
    const order = qualifyingOrderId ? orderById.get(qualifyingOrderId) : undefined;
    const maxFromMeta =
      typeof meta.maxOrderAmount === 'number'
        ? meta.maxOrderAmount
        : typeof meta.maxOrderAmount === 'string'
          ? Number(meta.maxOrderAmount)
          : Number(l.baseAmount);
    return {
      ledgerId: l.id,
      payoutAmount: Number(l.payoutAmount).toFixed(2),
      baseAmount: Number(l.baseAmount).toFixed(2),
      maxOrderAmount: Number.isFinite(maxFromMeta)
        ? maxFromMeta.toFixed(2)
        : Number(l.baseAmount).toFixed(2),
      qualifyingOrderId,
      qualifyingOrderCode: order?.code ?? null,
      consecutiveMonths:
        typeof meta.consecutiveMonths === 'number'
          ? meta.consecutiveMonths
          : null,
      cycleNumber:
        typeof meta.cycleNumber === 'number' ? meta.cycleNumber : null,
      qualifyRule: 'MAX_SINGLE_ORDER',
      chainMonths: Array.isArray(meta.chainMonths) ? (meta.chainMonths as string[]) : null,
      meta: l.meta,
      creditedAt: l.creditedAt,
    };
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
