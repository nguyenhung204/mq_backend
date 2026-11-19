/**
 * C1-1: exact integer math for proportional commission reversal on refunds.
 *
 * Everything is BigInt cents (money) or BigInt hundredths of a point; nothing
 * here touches floats, so credited x refunded can never lose precision.
 *
 * The reversal is CUMULATIVE: for a refunded total C (cents) of an order total
 * T (cents) the amount reversed so far must equal floor(base x C / T), computed
 * once from the cumulative value. Steps are the difference between two
 * cumulative targets, never a sum of per-step floors, so any sequence of
 * partial refunds reverses at most `base` (INV-B) and the remainder is carried
 * implicitly by the next step.
 */

/** floor(base * refunded / total); the whole base once the order is fully refunded. */
export function cumulativeShare(base: bigint, refunded: bigint, total: bigint): bigint {
  if (base <= 0n || refunded <= 0n || total <= 0n) return 0n;
  if (refunded >= total) return base;
  return (base * refunded) / total;
}

/** '12.34' / 12.34 / '12' -> 1234n (2 decimals, rounds half away from zero on a float input). */
export function toCents(value: string | number): bigint {
  if (typeof value === 'string' && /^\d+(\.\d{1,2})?$/.test(value)) {
    const [whole, frac = ''] = value.split('.');
    return BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'));
  }
  return BigInt(Math.round(Number(value) * 100));
}

/** 1234n -> '12.34' */
export function fromCents(cents: bigint): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const s = `${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
  return neg ? `-${s}` : s;
}
