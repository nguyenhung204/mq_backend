export enum CommissionType {
  REFERRAL = 'REFERRAL',
  TEAM = 'TEAM',
  GLOBAL = 'GLOBAL',
  LOYALTY = 'LOYALTY',
}

export enum CommissionLedgerStatus {
  PENDING = 'PENDING',
  CREDITED = 'CREDITED',
  VOID = 'VOID',
}

export const LOYALTY_MONTHLY_THRESHOLD_USD = 2000;
export const LOYALTY_MONTHS_REQUIRED = 12;
export const LOYALTY_BONUS_USD = 28000;
export const GLOBAL_FUND_PERCENT = 0.02;

/** Referral bonus gate (PNG flow-01): order subtotal USD, not enrollment SKU. */
export const REFERRAL_MIN_ORDER_SUBTOTAL_USD = 2000;

/** Hard cap for referral rate (rank table + per-user override), as fraction 0–1. */
export const REFERRAL_RATE_CAP = 0.1;
