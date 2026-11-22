import { randomBytes } from 'crypto';
import { isUniqueViolationOn } from '../../../common/db/unique-violation';
import {
  addCents,
  centsBigIntToString,
  mulCentsInt,
  parseDecimalToCentsBigInt,
} from '../../../common/money/money.util';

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

export function toMoneyString(value: number | string): string {
  if (typeof value === 'string') {
    return centsBigIntToString(parseDecimalToCentsBigInt(value, 2), 2);
  }
  if (!Number.isFinite(value)) {
    throw new Error('AMOUNT_INVALID: must be a finite number');
  }
  const cents = BigInt(Math.round((value + Number.EPSILON) * 100));
  return centsBigIntToString(cents, 2);
}

export function moneyAdd(...parts: string[]): string {
  const sumCents = parts.reduce(
    (acc, p) => addCents(acc, parseDecimalToCentsBigInt(p, 2)),
    0n,
  );
  return centsBigIntToString(sumCents, 2);
}

export function moneyMul(unit: string, qty: number): string {
  return centsBigIntToString(
    mulCentsInt(parseDecimalToCentsBigInt(unit, 2), qty),
    2,
  );
}
