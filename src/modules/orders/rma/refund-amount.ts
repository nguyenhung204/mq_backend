/**
 * R3: exact money helpers for partial refunds. Amounts are numeric(14,2)
 * strings in TWD; everything is compared in integer cents, never as floats.
 */
const MONEY_RE = /^\d{1,12}(\.\d{1,2})?$/;

export function isMoneyString(value: unknown): value is string {
  return typeof value === 'string' && MONEY_RE.test(value);
}

/** '1234.5' -> 123450. Throws on anything that is not a plain non-negative 2-decimal amount. */
export function moneyToCents(value: string | number): number {
  const s = typeof value === 'number' ? String(value) : value;
  if (!MONEY_RE.test(s)) throw new Error(`Invalid money amount: ${s}`);
  const [whole, frac = ''] = s.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

/** 123450 -> '1234.50' */
export function centsToMoney(cents: number): string {
  const whole = Math.floor(cents / 100);
  const frac = String(cents % 100).padStart(2, '0');
  return `${whole}.${frac}`;
}

export interface RefundDecision {
  /** Amount to store on the RMA (cents). */
  refundCents: number;
  /** Order total in cents. */
  totalCents: number;
  /** Completed refunds of earlier RMAs of the same order (cents). */
  priorCents: number;
}

/**
 * Validates the amount a seller/admin wants to refund. `requested` undefined =
 * the whole remaining amount (total minus refunds already completed).
 * Returns null when the amount is invalid (<= 0, or above what is left).
 */
export function decideRefundCents(
  total: string,
  priorCents: number,
  requested?: string,
): RefundDecision | null {
  const totalCents = moneyToCents(total);
  const remaining = totalCents - priorCents;
  if (remaining <= 0) return null;
  const refundCents = requested === undefined ? remaining : moneyToCents(requested);
  if (refundCents <= 0 || refundCents > remaining) return null;
  return { refundCents, totalCents, priorCents };
}

/** A completed refund is full when, with earlier ones, it covers the whole order total. */
export function isFullRefund(totalCents: number, priorCents: number, refundCents: number): boolean {
  return priorCents + refundCents >= totalCents;
}
