/**
 * Mutating / system-changing audit actions persisted to the audit file
 * and returned by GET /admin/audit-logs. Excludes auth noise (login/refresh/OTP).
 */
const MUTATING_EXACT = new Set([
  'auth.logout',
  'auth.forgot_password.reset',
  'shop.apply',
  // S1: money actions whose names are not covered by a mutating prefix.
  'admin.commission.period.mark_paid',
  'fx.rates.update',
  'settlement.void_on_refund',
  'settlement.refund_after_payout',
]);

/**
 * Money actions (S1): kept for AUDIT_MONEY_RETENTION_DAYS (default 365) rather
 * than the generic 90 days. Matched by prefix, so new actions in these
 * families are retained without a code change.
 */
export const MONEY_ACTION_PREFIXES = [
  'admin.wallet.',
  'admin.commission.',
  'admin.finance.',
  'admin.order.',
  'wallet.',
  'commission.',
  'finance.',
  'fx.',
  'settlement.',
  'order.refund_obligation.',
  'order.refund_case.',
  'admin.export.',
  // M1: commission runs / rates / ranks, refund decisions, payment decisions
  // and payout-destination changes are evidence that must outlive 90 days.
  'admin.mlm.commissions.',
  'admin.mlm.referral_rate.',
  'admin.mlm.rank',
  // R2b/R2c: dividend rate and slot changes decide who is paid how much
  'admin.dividend.',
  'mlm.rank.',
  'rma.',
  'order.payment.',
  // R5: system cancel of a PENDING order whose bill the seller left unhandled
  'order.auto_cancel_stale_bill',
  'order.sales_eligible',
  'shop.bank_info.',
  'shop.payment_qr.',
] as const;

export function isMoneyAction(action: string): boolean {
  return MONEY_ACTION_PREFIXES.some((prefix) => action.startsWith(prefix));
}

const MUTATING_PREFIXES = [
  'admin.user.',
  'admin.staff.',
  'admin.platform_staff.',
  'admin.shop.',
  'admin.product.',
  'admin.category.',
  'admin.backup.',
  'admin.dsar.',
  'admin.wallet.',
  'admin.mlm.',
  'admin.review.',
  'admin.banner.',
  'admin.media.',
  'admin.promo.',
  'admin.finance.',
  'admin.rbac.',
  'admin.notification.',
  'admin.settings.',
  'admin.dividend.',
  'admin.order.',
  'admin.export.',
  'product.',
  'user.',
  'wallet.',
  'commission.',
  'inventory.',
  'promo.',
  'rma.',
  'order.',
  'shop.',
  'mlm.',
  'finance.',
  // S1: money families persisted by prefix, so new actions are not log-only.
  'admin.commission.',
  'fx.',
  'settlement.',
] as const;

const MUTATING_DENY = new Set([
  'admin.shop.notify_mail',
  'admin.product.notify_mail',
]);

export function isMutatingAction(action: string): boolean {
  if (MUTATING_DENY.has(action)) {
    return false;
  }
  if (MUTATING_EXACT.has(action)) {
    return true;
  }
  return MUTATING_PREFIXES.some((prefix) => action.startsWith(prefix));
}
