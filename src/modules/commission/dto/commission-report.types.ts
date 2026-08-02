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
  creditedAt: Date | null;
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
  /** Full chain from F1 up to beneficiary: [{mlmRank, teamPercent}] */
  chainNodes: { mlmRank: number; teamPercent: number }[];
  /** F1 branch root whose volume triggered this entry */
  branchRootUserId: string | null;
  creditedAt: Date | null;
};

// ── Generic entry for GLOBAL / LOYALTY ───────────────────────────────────────
export type GenericCommissionEntry = {
  ledgerId: string;
  payoutAmount: string;
  baseAmount: string;
  ratePercent: string;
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

// ── Loyalty history ───────────────────────────────────────────────────────────
export type LoyaltyMonthRow = {
  yearMonth: string;
  personalPv: string;
  qualified: boolean;
  /** Running streak after this month (resets to 0 on miss) */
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
  /** All credited loyalty bonus entries for this user */
  bonusEntries: GenericCommissionEntry[];
};
