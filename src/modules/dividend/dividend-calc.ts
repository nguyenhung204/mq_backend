/**
 * R2d: pure dividend (加盟主分紅) calculation. No I/O, no clock. Money is integer
 * cents, rates are integer basis points (1000 = 10%), shares are whole NTD.
 * Intermediate products use BigInt (sales x rate and pool x slots can pass 2^53).
 *
 *   pool of one rate interval = floor(sales base x rate)            (cents)
 *   pool                      = sum of the interval pools           (cents)
 *   share of an account       = floor(pool x slots / total slots)   (whole NTD)
 *   remainder                 = pool - sum(shares)                  (cents)
 *
 * Invariant (INV3): sum(shares in cents) + remainder == pool, always.
 * No valid slot at all => the fund is 0 (client answer), so every output is 0.
 */
export const DEFAULT_DIVIDEND_RATE_BPS = 1000;
export const BPS_DENOMINATOR = 10_000;

export interface RateIntervalSales {
  rateBps: number;
  /** Sum of the sales base of the orders rewarded inside the interval (cents, >= 0). */
  salesBaseCents: number;
}

export interface AccountSlots {
  userId: string;
  slots: number;
}

export interface DividendCalcInput {
  intervals: RateIntervalSales[];
  accounts: AccountSlots[];
}

export interface DividendShare {
  userId: string;
  slots: number;
  /** Whole NTD (floored). */
  shareNtd: number;
}

export interface DividendCalcResult {
  /** floor(base x rate) per input interval, same order. */
  intervalPoolCents: number[];
  /** Sum of the interval pools before the "no slots" rule. */
  rawPoolCents: number;
  /** Fund actually distributed: rawPoolCents, or 0 when nobody holds a valid slot. */
  poolCents: number;
  totalSlots: number;
  shares: DividendShare[];
  /** pool - sum(shares): the amount left by flooring to whole NTD. */
  remainderCents: number;
}

function assertSafeNonNegInt(name: string, v: number): void {
  if (!Number.isSafeInteger(v) || v < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer, got ${String(v)}`);
  }
}

function toSafeNumber(name: string, v: bigint): number {
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError(`${name} exceeds the safe integer range`);
  return Number(v);
}

export function calculateDividend(input: DividendCalcInput): DividendCalcResult {
  const intervalPools: bigint[] = [];
  for (const iv of input.intervals) {
    assertSafeNonNegInt('salesBaseCents', iv.salesBaseCents);
    assertSafeNonNegInt('rateBps', iv.rateBps);
    if (iv.rateBps > BPS_DENOMINATOR) throw new RangeError('rateBps cannot exceed 10000');
    intervalPools.push((BigInt(iv.salesBaseCents) * BigInt(iv.rateBps)) / BigInt(BPS_DENOMINATOR));
  }
  const rawPool = intervalPools.reduce((a, b) => a + b, 0n);

  const holders = input.accounts.filter((a) => {
    assertSafeNonNegInt('slots', a.slots);
    return a.slots > 0;
  });
  const totalSlots = holders.reduce((a, b) => a + BigInt(b.slots), 0n);
  const pool = totalSlots === 0n ? 0n : rawPool;

  const shares: DividendShare[] = holders.map((a) => ({
    userId: a.userId,
    slots: a.slots,
    // floor(pool_cents x slots / total_slots / 100) in one division
    shareNtd: toSafeNumber('share', (pool * BigInt(a.slots)) / (totalSlots * 100n)),
  }));
  const distributedCents = shares.reduce((a, s) => a + BigInt(s.shareNtd) * 100n, 0n);

  return {
    intervalPoolCents: intervalPools.map((p) => toSafeNumber('intervalPool', p)),
    rawPoolCents: toSafeNumber('rawPool', rawPool),
    poolCents: toSafeNumber('pool', pool),
    totalSlots: toSafeNumber('totalSlots', totalSlots),
    shares,
    remainderCents: toSafeNumber('remainder', pool - distributedCents),
  };
}

/**
 * C1-8: take tax out of a TAX-INCLUSIVE sales base:
 *   base = base_before_tax x 10000 / (10000 + tax rate bps), per order, cut down to whole TWD (logic sheet #7); in and out are cents.
 * rate 0 returns the input unchanged. The report SQL applies the same formula per order.
 */
export function excludeTaxCents(baseBeforeTaxCents: number, taxRateBps: number): number {
  assertSafeNonNegInt('baseBeforeTaxCents', baseBeforeTaxCents);
  assertSafeNonNegInt('taxRateBps', taxRateBps);
  if (taxRateBps > BPS_DENOMINATOR) throw new RangeError('taxRateBps cannot exceed 10000');
  if (taxRateBps === 0) return baseBeforeTaxCents;
  const wholeTwd = (BigInt(baseBeforeTaxCents) * BigInt(BPS_DENOMINATOR / 100)) / BigInt(BPS_DENOMINATOR + taxRateBps);
  return toSafeNumber('taxExcludedBase', wholeTwd * 100n);
}

/* ---------- rate selection (R2b) ---------- */

export interface RateRow {
  id: string;
  seq: number;
  rateBps: number;
  /** YYYY-MM-DD, Asia/Taipei calendar day the rate starts to apply. */
  effectiveDate: string;
}

export interface RateInterval {
  /** Inclusive YYYY-MM-DD. */
  from: string;
  /** Inclusive YYYY-MM-DD. */
  to: string;
  rateBps: number;
  /** Id of the history row, or null for the implicit 10% default. */
  rateId: string | null;
}

const DAY_MS = 86_400_000;

export function addDays(date: string, days: number): string {
  const t = Date.parse(`${date}T00:00:00Z`) + days * DAY_MS;
  return new Date(t).toISOString().slice(0, 10);
}

/** The rate in force on `date`: latest effective_date <= date, ties broken by the later seq. */
export function rateOn(date: string, rates: RateRow[]): { rateBps: number; rateId: string | null } {
  let best: RateRow | null = null;
  for (const r of rates) {
    if (r.effectiveDate > date) continue;
    if (
      !best ||
      r.effectiveDate > best.effectiveDate ||
      (r.effectiveDate === best.effectiveDate && r.seq > best.seq)
    ) {
      best = r;
    }
  }
  return best
    ? { rateBps: best.rateBps, rateId: best.id }
    : { rateBps: DEFAULT_DIVIDEND_RATE_BPS, rateId: null };
}

/** Splits [first, last] (inclusive days) at every date where the rate in force changes. */
export function buildRateIntervals(first: string, last: string, rates: RateRow[]): RateInterval[] {
  const breaks = [...new Set(rates.map((r) => r.effectiveDate))]
    .filter((d) => d > first && d <= last)
    .sort();
  const starts = [first, ...breaks];
  const out: RateInterval[] = [];
  starts.forEach((from, i) => {
    const to = i + 1 < starts.length ? addDays(starts[i + 1], -1) : last;
    const { rateBps, rateId } = rateOn(from, rates);
    const prev = out[out.length - 1];
    if (prev && prev.rateBps === rateBps && prev.rateId === rateId) prev.to = to;
    else out.push({ from, to, rateBps, rateId });
  });
  return out;
}

/** Sums daily sales (keyed by ORDER date) into the interval that contains each day. */
export function assignSalesToIntervals(
  daily: Array<{ date: string; salesBaseCents: number; orderCount: number }>,
  intervals: RateInterval[],
): Array<RateInterval & { salesBaseCents: number; orderCount: number }> {
  const out = intervals.map((iv) => ({ ...iv, salesBaseCents: 0, orderCount: 0 }));
  for (const d of daily) {
    const iv = out.find((x) => d.date >= x.from && d.date <= x.to);
    if (!iv) throw new RangeError(`sales on ${d.date} fall outside every rate interval`);
    assertSafeNonNegInt('salesBaseCents', d.salesBaseCents);
    iv.salesBaseCents += d.salesBaseCents;
    iv.orderCount += d.orderCount;
  }
  return out;
}

/**
 * Logic sheet #6: each order takes the rate in force on ITS date, which can lie before the quarter it is rewarded in. The
 * intervals therefore stretch over every order date; one that is wholly outside the quarter and holds no order is dropped.
 */
export function salesByOrderDateRate(
  daily: Array<{ date: string; salesBaseCents: number; orderCount: number }>,
  quarterFirstDay: string,
  quarterLastDay: string,
  rates: RateRow[],
): Array<RateInterval & { salesBaseCents: number; orderCount: number }> {
  const first = daily.reduce((a, d) => (d.date < a ? d.date : a), quarterFirstDay);
  const last = daily.reduce((a, d) => (d.date > a ? d.date : a), quarterLastDay);
  return assignSalesToIntervals(daily, buildRateIntervals(first, last, rates)).filter(
    (iv) => iv.orderCount > 0 || (iv.to >= quarterFirstDay && iv.from <= quarterLastDay),
  );
}
