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

export function previousYearMonthUtc(yearMonth: string): string {
  const [y, m] = yearMonth.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
