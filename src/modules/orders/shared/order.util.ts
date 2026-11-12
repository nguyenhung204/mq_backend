import { randomBytes } from 'crypto';

export function generateOrderCode(now = new Date()): string {
  const day = now.toISOString().slice(0, 10).replace(/-/g, '');
  const suffix = randomBytes(ORDER_CODE_SUFFIX_BYTES).toString('hex').toUpperCase();
  return `ORD-${day}-${suffix}`;
}

/** 4 bytes = 8 hex chars per day (was 4 chars: ~7% collision at 100 orders/day). */
export const ORDER_CODE_SUFFIX_BYTES = 4;
/** Attempts (including the first) before a code collision is surfaced. */
export const ORDER_CODE_MAX_ATTEMPTS = 3;

/** True when `err` is a Postgres unique violation on the order code. */
export function isOrderCodeCollision(err: unknown): boolean {
  const e = err as {
    code?: string;
    constraint?: string;
    detail?: string;
    driverError?: { code?: string; constraint?: string; detail?: string };
  } | null;
  const src = e?.driverError ?? e;
  if (!src || (src.code ?? e?.code) !== '23505') return false;
  const hint = `${src.constraint ?? ''} ${src.detail ?? ''}`.toLowerCase();
  return hint.includes('code');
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
