import { CommissionType } from '../../../common/constants/commission.constants';

// ── Referral entry — enriched with order + buyer info ────────────────────────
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
  /** AUDIT-001: order / ledger joining gate */
  isJoining: boolean;
  joiningOrderId: string | null;
  policyVersion: string | null;
  creditedAt: Date | null;
};

/** MQ-09: a member of the month's TEAM settlement and the rank it was calculated with. */
export type SettlementRank = {
  userId: string;
  email: string;
  fullName: string | null;
  mlmRank: number;
  rankName: string;
};

// ── Team entry — enriched with differential audit fields ─────────────────────
export type TeamCommissionEntry = {
  ledgerId: string;
  payoutAmount: string;
  baseAmount: string;
  /** Beneficiary's own team % for their rank */
  teamPercent: string;
  /** Highest % already paid by a node below in the chain */
  maxBelow: string;
  /** paidPercent = teamPercent − maxBelow */
  paidPercent: string;
  /** Full chain from leaf up to beneficiary: [{mlmRank, teamPercent}] */
  chainNodes: { mlmRank: number; teamPercent: number }[];
  /** Leaf whose personal volume triggered this entry */
  branchRootUserId: string | null;
  branchRootEmail: string | null;
  branchRootFullName: string | null;
  creditedAt: Date | null;
};

// ── Generic entry for GLOBAL ─────────────────────────────────────────────────
export type GenericCommissionEntry = {
  ledgerId: string;
  payoutAmount: string;
  baseAmount: string;
  ratePercent: string;
  meta: Record<string, unknown> | null;
  creditedAt: Date | null;
};

/** LOYALTY payout row — max-order qualify + streak/cycle audit fields */
export type LoyaltyCommissionEntry = {
  ledgerId: string;
  payoutAmount: string;
  baseAmount: string;
  /** Max single DELIVERED order amount used as qualify base */
  maxOrderAmount: string;
  qualifyingOrderId: string | null;
  qualifyingOrderCode: string | null;
  consecutiveMonths: number | null;
  cycleNumber: number | null;
  qualifyRule: 'MAX_SINGLE_ORDER';
  /** MQ-08: the 12 months that earned the bonus (null on rows of the old rule) */
  chainMonths: string[] | null;
  meta: Record<string, unknown> | null;
  creditedAt: Date | null;
};

// ── Per-user row (generic over entry type) ────────────────────────────────────
export type CommissionUserRow<E = GenericCommissionEntry> = {
  userId: string;
  email: string;
  fullName: string | null;
  mlmRank: number;
  rankName: string;
  totalPayout: string;
  entries: E[];
};

// ── Per-type summary ──────────────────────────────────────────────────────────
export type CommissionTypeSummary<E = GenericCommissionEntry> = {
  type: CommissionType;
  recipientCount: number;
  totalPayout: string;
  users: CommissionUserRow<E>[];
};

// ── Global fund tier breakdown ────────────────────────────────────────────────
export type GlobalFundTierReport = {
  tier: number;
  poolAmount: string;
  /** PAID = credited; COMPANY_KEPT = no eligible users; NOT_RUN = batch hasn't run */
  status: 'PAID' | 'COMPANY_KEPT' | 'NOT_RUN';
  eligibleCount: number;
  paidTotal: string;
  companyKept: string;
  users: CommissionUserRow<GenericCommissionEntry>[];
};

// ── KPI block ─────────────────────────────────────────────────────────────────
export type CommissionReportKpi = {
  /** (grandTotalPayout / GMV) × 100 */
  commissionToGmvPercent: string;
  totalEntries: number;
  totalRecipients: number;
  /** Sum of global tier pools retained by company (no eligible users) */
  companyKeptTotal: string;
  /**
   * COMPLETED — batch ran and credited ≥1 row this period
   * NOT_RUN   — GMV > 0 but no monthly batch rows found
   * NO_VOLUME — GMV = 0
   */
  batchStatus: 'COMPLETED' | 'NOT_RUN' | 'NO_VOLUME';
  generatedAt: Date;
};

// ── Full report ───────────────────────────────────────────────────────────────
export type CommissionReport = {
  yearMonth: string;
  /** Quarter containing yearMonth, e.g. 2026Q2 — GLOBAL is settled by this key. */
  globalPeriodKey: string;
  gmv: string;
  deliveredOrderCount: number;
  globalGmv: string;
  globalOrderCount: number;
  globalFxAsOf: string | null;
  globalFundPercent: number;
  globalPoolPerTier: string;
  grandTotalPayout: string;
  /** MQ-03 "khoản thu từ tính toán chênh lệch": cut off by truncating bonuses to whole units, kept by the company. */
  roundingDifference: { twd: string; points: string };
  /**
   * PENDING (held by COMMISSION_PAYOUT_HOLD) commissions of the same period,
   * counted separately; `grandTotalPayout` and the per-type summaries keep
   * meaning CREDITED only (M4). Amounts are TWD ledger amounts.
   */
  pendingAmount: string;
  pending: Record<CommissionType, { count: number; amount: string }>;
  kpi: CommissionReportKpi;
  referral: CommissionTypeSummary<ReferralCommissionEntry>;
  team: CommissionTypeSummary<TeamCommissionEntry> & { ranksUsed: SettlementRank[] };
  global: CommissionTypeSummary<GenericCommissionEntry> & { tiers: GlobalFundTierReport[] };
  /** MQ-08: absent while the bonus is off and the period has none of it */
  loyalty?: CommissionTypeSummary<LoyaltyCommissionEntry>;
};

// ── Loyalty history ───────────────────────────────────────────────────────────
export type LoyaltyMonthRow = {
  yearMonth: string;
  /** Sum of DELIVERED subtotals (informational only — not used to qualify) */
  personalPv: string;
  /** Max single DELIVERED order — LOY-001 qualify basis */
  maxOrderAmount: string;
  qualifyingOrderId: string | null;
  qualifyingOrderCode: string | null;
  deliveredOrderCount: number;
  qualified: boolean;
  /** Running streak after this month (resets to 0 on miss) */
  streakAfter: number;
  status: 'QUALIFIED' | 'RESET' | 'NO_DATA';
  resetReason: 'below_max_order_threshold' | 'no_delivered_orders' | null;
};

export type LoyaltyHistoryReport = {
  /** MQ-08: the switch, and the first month that counts (null while off) */
  enabled: boolean;
  countingFromMonth: string | null;
  userId: string;
  email: string;
  fullName: string | null;
  mlmRank: number;
  rankName: string;
  currentStreak: number;
  lastLoyaltyQualifiedMonth: string | null;
  completedCycles: number;
  qualifyRule: 'MAX_SINGLE_ORDER';
  thresholdTwd: number;
  months: LoyaltyMonthRow[];
  /** All credited loyalty bonus entries for this user */
  bonusEntries: LoyaltyCommissionEntry[];
};

/** M4: fold PENDING ledger rows into per-type counts/amounts (TWD). */
export function summarizePendingByType(
  rows: Array<{ type: CommissionType; payoutAmount: string }>,
): { pendingAmount: string; pending: CommissionReport['pending'] } {
  const pending = Object.fromEntries(
    Object.values(CommissionType).map((t) => [t, { count: 0, amount: 0 }]),
  ) as Record<CommissionType, { count: number; amount: number }>;
  let total = 0;
  for (const r of rows) {
    const amt = Number(r.payoutAmount);
    pending[r.type].count += 1;
    pending[r.type].amount += amt;
    total += amt;
  }
  return {
    pendingAmount: total.toFixed(2),
    pending: Object.fromEntries(
      Object.entries(pending).map(([t, v]) => [
        t,
        { count: v.count, amount: v.amount.toFixed(2) },
      ]),
    ) as CommissionReport['pending'],
  };
}
