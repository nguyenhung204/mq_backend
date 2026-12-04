/**
 * INDEPENDENT oracle of the franchise-owner dividend (加盟主分紅), BigInt only, written from the spec text and from raw data.
 * It imports NOTHING from src/modules (no production calculation is reused).
 *
 * Sources (clause by clause):
 *  [DOC]  ../MQ_PLAZA_Phan_Tich_Thay_Doi_20261111.md
 *    2.1  quarters are calendar quarters (01/01-31/03, ...); slots = the number at the END of the quarter, no averaging;
 *         a quarter with no valid slot has fund 0.
 *    2.2  sales base = price AFTER discount of a completed order; shipping is a separate field and is not part of the base
 *         (the code reads it as total - shipping); a cancelled / returned order, or the refunded part, is out.
 *    2.3  default rate 10%, a new rate applies from its effective date; pool = sum(sales per rate interval x interval rate);
 *         share = pool x slots / total slots; the decimals of a share are dropped (1,234.99 -> 1,234 NTD);
 *         tax switch off = price already includes tax; on = the tax is taken out of the base.
 *    5    SIT table: slots 1 -> 3 uses 3; rate change mid-quarter uses both rates; cancel/refund before the lock lowers sales.
 *  [CODE] dividend-calc.ts / dividend-report.service.ts doc comments, where the doc is silent:
 *    - the sub-cent rounding is floor(), per RATE INTERVAL (a rate row), then summed;
 *    - tax is taken out per ORDER: base x 10000 / (10000 + taxBps), cut down to whole TWD (no tax: unchanged);
 *    - the rate day of an order is the Asia/Taipei calendar day it was placed (the quarter still follows eligibility); the rate in force on a day = latest effective date <= day,
 *      ties -> the later row (higher seq); default 10% when no row applies;
 *    - a LOCKED quarter subtracts only refunds completed up to its lock instant (end + XX days + 1 minute);
 *    - slots: latest entry with quarter <= Q (then highest seq); an entry whose expiry <= quarter end counts 0 and an older one is
 *      not resurrected.
 *  [CODE] dividend-settlement-calc.ts: points = amount TWD x fx / peg, 2 decimals, half-up (done here in exact rationals).
 */
export interface OOrder {
  /** price after discount (the `total` column), cents */
  totalCents: bigint;
  shipCents: bigint;
  status: string;
  /** ISO instant of sales_eligible_at, null = not eligible */
  eligibleAt: string | null;
  /** ISO instant the order was placed (earlier of entry and delivery); omitted = eligibleAt */
  orderedAt?: string;
  refunds: Array<{ cents: bigint; status: string; changedAt: string }>;
}
export interface ORate {
  bps: bigint;
  /** YYYY-MM-DD */
  effective: string;
}
export interface OEntry {
  user: string;
  quarter: string;
  slots: number;
  expiresAt: string | null;
}
export interface OInput {
  quarter: string;
  orders: OOrder[];
  /** in insertion order: the index is the seq */
  rates: ORate[];
  /** tax rate in bps AS IT WAS at the lock instant for a locked quarter (the oracle does not decide it) */
  taxBps: bigint;
  /** edit window XX in days; null = quarter not locked (every refund counts) */
  lockWindowDays: number | null;
  /** in insertion order: the index is the seq */
  entries: OEntry[];
}
export interface OResult {
  poolCents: bigint;
  rawPoolCents: bigint;
  totalSlots: bigint;
  /** user -> whole NTD, only accounts with slots > 0 */
  shareNtd: Map<string, bigint>;
  remainderCents: bigint;
  salesBaseCents: bigint;
  /** one entry per rate row actually in force inside the quarter */
  intervals: Array<{ key: string; bps: bigint; baseCents: bigint; poolCents: bigint; orders: number }>;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** [start, end) of a calendar quarter in Asia/Taipei (UTC+8, no DST) as epoch ms */
export function oQuarterRange(q: string): { start: number; end: number } {
  const y = Number(q.slice(0, 4));
  const n = Number(q.slice(5));
  return { start: Date.UTC(y, (n - 1) * 3, 1) - 8 * HOUR, end: Date.UTC(y, n * 3, 1) - 8 * HOUR };
}
export const oLockAt = (q: string, days: number): number => oQuarterRange(q).end + days * DAY + 60_000;
const taipeiDay = (ms: number): string => new Date(ms + 8 * HOUR).toISOString().slice(0, 10);

export function oracleDividend(inp: OInput): OResult {
  const { start, end } = oQuarterRange(inp.quarter);
  const lockAt = inp.lockWindowDays == null ? null : oLockAt(inp.quarter, inp.lockWindowDays);

  const buckets = new Map<string, { bps: bigint; base: bigint; orders: number }>();
  let salesBase = 0n;
  for (const o of inp.orders) {
    if (o.status !== 'DELIVERED' || o.eligibleAt == null) continue;
    const t = Date.parse(o.eligibleAt);
    if (!(t >= start && t < end)) continue;
    let refunded = 0n;
    for (const r of o.refunds) {
      if (r.status !== 'COMPLETED') continue;
      if (lockAt != null && Date.parse(r.changedAt) > lockAt) continue;
      refunded += r.cents;
    }
    let gross = o.totalCents - o.shipCents - refunded;
    if (gross < 0n) gross = 0n;
    const base = inp.taxBps === 0n ? gross : ((gross * 100n) / (10_000n + inp.taxBps)) * 100n;
    // rate row in force on the Taipei day the order was placed (logic sheet #6)
    const day = taipeiDay(o.orderedAt ? Date.parse(o.orderedAt) : t);
    let best = -1;
    inp.rates.forEach((r, i) => {
      if (r.effective > day) return;
      if (best < 0 || r.effective > inp.rates[best].effective || (r.effective === inp.rates[best].effective && i > best)) best = i;
    });
    const key = best < 0 ? 'default' : `row${best}`;
    const bps = best < 0 ? 1000n : inp.rates[best].bps;
    const b = buckets.get(key) ?? { bps, base: 0n, orders: 0 };
    b.base += base;
    b.orders += 1;
    buckets.set(key, b);
    salesBase += base;
  }
  const intervals = [...buckets.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, b]) => ({ key, bps: b.bps, baseCents: b.base, poolCents: (b.base * b.bps) / 10_000n, orders: b.orders }));
  const rawPool = intervals.reduce((a, i) => a + i.poolCents, 0n);

  // slots at the END of the quarter: latest (quarter, seq) among entries with quarter <= Q
  const latest = new Map<string, { quarter: string; seq: number; e: OEntry }>();
  inp.entries.forEach((e, seq) => {
    if (e.quarter > inp.quarter) return;
    const cur = latest.get(e.user);
    if (!cur || e.quarter > cur.quarter || (e.quarter === cur.quarter && seq > cur.seq)) latest.set(e.user, { quarter: e.quarter, seq, e });
  });
  const held = new Map<string, bigint>();
  for (const [user, { e }] of latest) {
    const expired = e.expiresAt != null && Date.parse(e.expiresAt) <= end;
    const s = expired ? 0n : BigInt(e.slots);
    if (s > 0n) held.set(user, s);
  }
  let totalSlots = 0n;
  for (const s of held.values()) totalSlots += s;
  const pool = totalSlots === 0n ? 0n : rawPool;
  const shareNtd = new Map<string, bigint>();
  let distributed = 0n;
  for (const [user, s] of held) {
    const ntd = (pool * s) / (totalSlots * 100n);
    shareNtd.set(user, ntd);
    distributed += ntd * 100n;
  }
  return { poolCents: pool, rawPoolCents: rawPool, totalSlots, shareNtd, remainderCents: pool - distributed, salesBaseCents: salesBase, intervals };
}

/** exact decimal string "0.0312" -> [numerator, denominator] */
function dec(s: string): [bigint, bigint] {
  const [i, f = ''] = s.split('.');
  return [BigInt(i + f), 10n ** BigInt(f.length)];
}

/** points (in 1/100) of a whole-NTD amount: MQ-03 truncates ntd x fx / peg to WHOLE points, exact rationals */
export function oraclePointsCents(ntd: bigint, fx: string, peg: string): bigint {
  const [fn, fd] = dec(fx);
  const [pn, pd] = dec(peg);
  return ((ntd * fn * pd) / (fd * pn)) * 100n;
}

/** "12.34" (any scale, extra digits must be zero) -> 1234n */
export function textToCents(t: string): bigint {
  const neg = t.startsWith('-');
  const [i, f = ''] = t.replace('-', '').split('.');
  const frac = f.padEnd(2, '0');
  if (/[1-9]/.test(frac.slice(2))) throw new Error(`more than 2 decimals: ${t}`);
  const v = BigInt(i) * 100n + BigInt(frac.slice(0, 2));
  return neg ? -v : v;
}
