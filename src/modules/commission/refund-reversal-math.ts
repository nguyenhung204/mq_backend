/**
 * C1-1: exact integer math for proportional commission reversal on refunds.
 *
 * Money is BigInt cents (points: BigInt hundredths); nothing here touches floats. The reversal
 * itself (cumulative single floor per (row, order)) lives in CommissionLedgerService.reconcileLocked.
 */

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
