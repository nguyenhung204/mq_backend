import { randomBytes } from 'crypto';
import { isUniqueViolationOn } from '../../../common/db/unique-violation';

export function generateOrderCode(now = new Date()): string {
  const day = now.toISOString().slice(0, 10).replace(/-/g, '');
  const suffix = randomBytes(ORDER_CODE_SUFFIX_BYTES).toString('hex').toUpperCase();
  return `ORD-${day}-${suffix}`;
}

/** 4 bytes = 8 hex chars per day (was 4 chars: ~7% collision at 100 orders/day). */
export const ORDER_CODE_SUFFIX_BYTES = 4;
/** Attempts (including the first) before a code collision is surfaced. */
export const ORDER_CODE_MAX_ATTEMPTS = 3;

/** True when `err` is a unique violation on orders.code specifically. */
export function isOrderCodeCollision(err: unknown): boolean {
  return isUniqueViolationOn(err, 'orders', 'code');
}

export function toMoneyString(value: number): string {
  return value.toFixed(2);
}

export function moneyAdd(...parts: string[]): string {
  const sum = parts.reduce((acc, p) => acc + Number(p), 0);
  return toMoneyString(sum);
}

export function moneyMul(unit: string, qty: number): string {
  return toMoneyString(Number(unit) * qty);
}
