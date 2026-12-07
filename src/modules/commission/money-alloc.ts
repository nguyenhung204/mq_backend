/**
 * Allocate `totalMinor` (integer minor units) across `n` recipients with
 * largest-remainder so the sum of shares equals total exactly.
 */
export function allocateEvenlyMinor(totalMinor: number, n: number): number[] {
  // Guard garbage input: non-finite total, or n that is not a positive integer.
  if (!Number.isInteger(n) || n <= 0) return [];
  if (!Number.isFinite(totalMinor)) return [];
  if (totalMinor <= 0) return Array(n).fill(0);
  const base = Math.floor(totalMinor / n);
  const rem = totalMinor - base * n;
  const out = Array.from({ length: n }, () => base);
  // Deterministic: give +1 to the first `rem` recipients
  for (let i = 0; i < rem; i++) out[i] += 1;
  return out;
}

/** Split a decimal money pool across n people without exceeding the pool. */
export function allocateEvenlyMoney(pool: number, n: number): number[] {
  if (!Number.isFinite(pool)) return [];
  const totalMinor = Math.round(pool * 100);
  return allocateEvenlyMinor(totalMinor, n).map((m) => Number((m / 100).toFixed(2)));
}

/** Exact decimal expansion of a finite number's shortest string form: value = digits / 10^scale (sign dropped). */
export function toDecimalParts(x: number): { digits: bigint; scale: number } {
  const [mant, exp = '0'] = String(Math.abs(x)).split('e');
  const [int, frac = ''] = mant.split('.');
  // shift the decimal point by the exponent so BigInt never sees an exponent form
  const shift = Number(exp);
  const scale = frac.length - shift;
  const digits = BigInt(int + frac);
  return scale >= 0
    ? { digits, scale }
    : { digits: digits * 10n ** BigInt(-scale), scale: 0 };
}

/**
 * amount * (rate - deduct), TRUNCATED to cents (MQ-03: nothing is ever rounded up). This is the formula value of a bonus; the
 * whole-unit cut that is actually paid happens once, where the bonus is credited, so the cut-off part can be reported.
 * Computed with BigInt on the decimal strings, so binary-float error (0.29 * 100 = 28.999...) never loses a unit.
 * Non-finite input passes through as before; a rate that is not above `deduct` pays 0; a negative amount keeps its sign.
 */
export function mulFloorMoney(amount: number, rate: number, deduct = 0): number {
  if (!Number.isFinite(amount) || !Number.isFinite(rate) || !Number.isFinite(deduct)) {
    return amount * Math.max(0, rate - deduct);
  }
  const a = toDecimalParts(amount);
  const r = toDecimalParts(rate);
  const d = toDecimalParts(deduct);
  const rs = Math.max(r.scale, d.scale);
  const net =
    r.digits * 10n ** BigInt(rs - r.scale) * (rate < 0 ? -1n : 1n) -
    d.digits * 10n ** BigInt(rs - d.scale) * (deduct < 0 ? -1n : 1n);
  if (net <= 0n || a.digits === 0n) return 0;
  const prod = a.digits * net; // value = prod / 10^(a.scale + rs)
  const s = a.scale + rs;
  const cents = s <= 2 ? prod * 10n ** BigInt(2 - s) : prod / 10n ** BigInt(s - 2);
  const out = Number(`${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`);
  return amount < 0 ? -out : out;
}

/** MQ-07: trunc(a * b / divisor) in whole units, exact on the decimal strings. Inputs are not negative. */
export function truncWholeProduct(a: number, b: number, divisor = 1): number {
  const x = toDecimalParts(a);
  const y = toDecimalParts(b);
  const d = toDecimalParts(divisor);
  return Number((x.digits * y.digits * 10n ** BigInt(d.scale)) / (d.digits * 10n ** BigInt(x.scale + y.scale)));
}

/** Whole money units each of `n` members is paid from a pool: floor(pool / n). The same for everybody. */
export function evenWholeShare(pool: number, n: number): number {
  if (!Number.isFinite(pool) || pool <= 0 || !Number.isInteger(n) || n <= 0) return 0;
  return Math.floor(Math.round(pool * 100) / (n * 100));
}

/**
 * MQ-12: whole units for the lines of ONE bonus that is cut once, on its sum. Each line is worth volume * (rate - deduct)
 * (computed exactly); the lines get floor(sum) together: each its own whole part, then one more unit to the largest
 * fractions (ties: earlier line) until the sum is reached.
 */
export function wholeSharesOfSum(lines: Array<{ volume: number; rate: number; deduct: number }>): number[] {
  const parts = lines.map((l) => {
    const a = toDecimalParts(l.volume);
    const r = toDecimalParts(l.rate);
    const d = toDecimalParts(l.deduct);
    const rs = Math.max(r.scale, d.scale);
    const net = r.digits * 10n ** BigInt(rs - r.scale) - d.digits * 10n ** BigInt(rs - d.scale);
    return { num: net > 0n ? a.digits * net : 0n, scale: a.scale + rs };
  });
  const scale = parts.reduce((m, p) => Math.max(m, p.scale), 0);
  const one = 10n ** BigInt(scale);
  const exact = parts.map((p) => p.num * 10n ** BigInt(scale - p.scale));
  const out = exact.map((e) => e / one);
  let left = exact.reduce((s, e) => s + e, 0n) / one - out.reduce((s, w) => s + w, 0n);
  const byFraction = exact
    .map((e, i) => ({ i, frac: e % one }))
    .sort((x, y) => (x.frac === y.frac ? x.i - y.i : x.frac > y.frac ? -1 : 1));
  for (const { i } of byFraction) {
    if (left <= 0n) break;
    out[i] += 1n;
    left -= 1n;
  }
  return out.map(Number);
}

export function previousYearMonthUtc(yearMonth: string): string {
  const [y, m] = yearMonth.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
