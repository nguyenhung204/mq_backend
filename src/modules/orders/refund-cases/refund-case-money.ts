/**
 * C2-1: exact money for refund cases. Amounts are integer cents (BigInt in code, bigint in the
 * database, a decimal string on the wire). No floats anywhere.
 */
const DEC_RE = /^\d{1,14}(\.\d{1,8})?$/;

/** '1234.5' -> 123450n (2 dp max). */
export function decimalToCents(value: string): bigint {
  if (!/^\d{1,14}(\.\d{1,2})?$/.test(value))
    throw new Error(`Invalid money amount: ${value}`);
  const [whole, frac = ''] = value.split('.');
  return BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'));
}

/** 123450n -> '1234.50' (non-negative) */
export function centsToDecimal(cents: bigint | string): string {
  const c = typeof cents === 'bigint' ? cents : BigInt(cents);
  const neg = c < 0n;
  const abs = neg ? -c : c;
  const s = `${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
  return neg ? `-${s}` : s;
}

/**
 * Display-currency cents of a TWD refund at the order's LOCKED fx snapshot (1 TWD = fx display units),
 * rounded half up on integer math. A refund of the whole order total is the stored display total, so a
 * full refund shows exactly what the buyer paid (same rule as formatRefundAmount, without floats).
 * Returns null when the order has no usable snapshot.
 */
export function displayCentsFor(input: {
  refundCents: bigint;
  orderTotalCents: bigint;
  displayTotal: string | null;
  fxRate: string | null;
  displayCurrency: string | null;
}): bigint | null {
  const {
    refundCents,
    orderTotalCents,
    displayTotal,
    fxRate,
    displayCurrency,
  } = input;
  if (
    !displayCurrency ||
    displayTotal == null ||
    fxRate == null ||
    !DEC_RE.test(fxRate)
  )
    return null;
  const [w, f = ''] = fxRate.split('.');
  const scale = 10n ** BigInt(f.length);
  const fx = BigInt(w) * scale + BigInt(f || '0');
  if (fx <= 0n) return null;
  if (refundCents === orderTotalCents) return decimalToCents(displayTotal);
  return (refundCents * fx + scale / 2n) / scale;
}
