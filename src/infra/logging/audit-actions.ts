/**
 * Mutating / system-changing audit actions persisted to the audit file
 * and returned by GET /admin/audit-logs. Excludes auth noise (login/refresh/OTP).
 */
const MUTATING_EXACT = new Set([
  'auth.logout',
  'auth.forgot_password.reset',
  'shop.apply',
]);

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
  'admin.order.',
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
