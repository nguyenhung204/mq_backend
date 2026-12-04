export enum CommissionType {
  REFERRAL = 'REFERRAL',
  TEAM = 'TEAM',
  GLOBAL = 'GLOBAL',
  /** 全勤獎, off unless the setting loyaltyBonusEnabled is on (MQ-08). */
  LOYALTY = 'LOYALTY',
}

export enum CommissionLedgerStatus {
  PENDING = 'PENDING',
  CREDITED = 'CREDITED',
  VOID = 'VOID',
}

/**
 * When true (default until customer accepts Excel nghiệm thu), commission
 * rows stay PENDING and do not credit the wallet. Set COMMISSION_PAYOUT_HOLD=false
 * only after Gate 1–3 pass and customer sign-off.
 */
export function isCommissionPayoutHeld(): boolean {
  const raw = (process.env.COMMISSION_PAYOUT_HOLD ?? 'true').toLowerCase();
  return raw !== 'false' && raw !== '0' && raw !== 'off';
}

export const LOYALTY_MONTHLY_THRESHOLD_TWD = 2000;
export const LOYALTY_MONTHS_REQUIRED = 12;
export const LOYALTY_BONUS_TWD = 28000;
export const GLOBAL_FUND_PERCENT = 0.02;

/** Referral bonus gate (PNG flow-01): order subtotal TWD, not enrollment SKU. */
export const REFERRAL_MIN_ORDER_SUBTOTAL_TWD = 2000;

/** Hard cap for referral rate (rank table + per-user override), as fraction 0–1. */
export const REFERRAL_RATE_CAP = 0.1;

/**
 * Policy version stamped on commission ledger meta for audit (AUDIT-001).
 * Bump when acceptance gates / Excel policy change.
 */
export const COMMISSION_POLICY_VERSION = '2026-08-acceptance-v2-gmt8';
