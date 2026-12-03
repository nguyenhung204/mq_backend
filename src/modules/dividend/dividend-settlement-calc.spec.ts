import { calculateDividend } from './dividend-calc';
import { buildSnapshotItems, isBalanced, pointsForCents, snapshotHash } from './dividend-settlement-calc';

/** deterministic PRNG (mulberry32): the same seeds every run */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const int = (r: () => number, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));

describe('dividend settlement money (BigInt oracle, INV-D3)', () => {
  it('500 random slot / rate sets: items + remainder = pool exactly, and every item equals an independent BigInt oracle', () => {
    for (let seed = 1; seed <= 500; seed += 1) {
      const r = rng(seed);
      const intervals = Array.from({ length: int(r, 1, 4) }, () => ({ salesBaseCents: int(r, 0, 2_000_000_000_000), rateBps: int(r, 0, 10_000) }));
      const accounts = Array.from({ length: int(r, 0, 60) }, (_, i) => ({ userId: `u${String(i).padStart(3, '0')}`, slots: int(r, 0, 100) }));
      const calc = calculateDividend({ intervals, accounts });
      const items = buildSnapshotItems(calc.shares, 0.0312, 0.99999);

      // independent oracle, written from the rule, not from the code
      const total = accounts.reduce((a, x) => a + BigInt(x.slots), 0n);
      let rawPool = 0n;
      for (const iv of intervals) rawPool += (BigInt(iv.salesBaseCents) * BigInt(iv.rateBps)) / 10000n;
      const pool = total === 0n ? 0n : rawPool;
      const expected = new Map<string, bigint>();
      for (const a of accounts) if (a.slots > 0) expected.set(a.userId, ((pool * BigInt(a.slots)) / (total * 100n)) * 100n);
      const paid = [...expected.values()].reduce((a, b) => a + b, 0n);

      expect(BigInt(calc.poolCents)).toBe(pool);
      expect(items.map((i) => [i.userId, i.amountTwdCents])).toEqual([...expected].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
      expect(paid + BigInt(calc.remainderCents)).toBe(pool);
      expect(isBalanced(BigInt(calc.poolCents), BigInt(calc.remainderCents), items.map((i) => i.amountTwdCents))).toBe(true);
      // one cent either way breaks the books
      if (pool > 0n) {
        expect(isBalanced(pool, BigInt(calc.remainderCents) + 1n, items.map((i) => i.amountTwdCents))).toBe(false);
        expect(isBalanced(pool + 1n, BigInt(calc.remainderCents), items.map((i) => i.amountTwdCents))).toBe(false);
      }
      for (const i of items) {
        expect(i.amountTwdCents % 100n).toBe(0n); // whole TWD
        expect(i.status).toBe(i.amountTwdCents === 0n || Number(i.points) === 0 ? 'SKIPPED_ZERO' : 'PENDING');
      }
    }
  });

  it('isBalanced is exact in BigInt beyond 2^53 and rejects negatives and a remainder above the pool', () => {
    const big = 9_007_199_254_740_993n; // 2^53 + 1: a float would lose the 1
    expect(isBalanced(big, 1n, [big - 1n])).toBe(true);
    expect(isBalanced(big, 0n, [big - 1n])).toBe(false);
    expect(isBalanced(100n, 0n, ['40', '60'])).toBe(true);
    expect(isBalanced(100n, 0n, ['40', '61'])).toBe(false);
    expect(isBalanced(100n, 0n, [-1n, 101n])).toBe(false);
    expect(isBalanced(100n, 200n, [-100n])).toBe(false);
    expect(isBalanced(0n, 0n, [])).toBe(true);
  });

  it('points are the commission rule: floor(twd x fx / peg) whole points; never negative; 2 decimals as text', () => {
    expect(pointsForCents(500000n, 0.0312, 0.99999)).toBe('156.00');
    expect(pointsForCents(9500000n, 0.0312, 0.99999)).toBe('2964.00');
    expect(pointsForCents(0n, 0.0312, 0.99999)).toBe('0.00');
    expect(pointsForCents(100n, 1, 1)).toBe('1.00');
    expect(pointsForCents(100n, 0.0312, 0)).toBe(pointsForCents(100n, 0.0312, 0.99999)); // peg 0 falls back to the default (existing rule)
    expect(() => pointsForCents(-1n, 1, 1)).toThrow(RangeError);
  });

  it('refuses a share that is not a whole non-negative TWD amount', () => {
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
      expect(() => buildSnapshotItems([{ userId: 'u', slots: 1, shareNtd: bad }], 0.03, 1)).toThrow(RangeError);
    }
  });

  it('the snapshot hash covers every frozen figure and ignores the order the accounts came in', () => {
    const items = buildSnapshotItems([{ userId: 'b', slots: 2, shareNtd: 20 }, { userId: 'a', slots: 1, shareNtd: 10 }], 0.03, 1);
    const base = { quarter: '2026Q3', poolCents: 3000n, remainderCents: 0n, taxBps: 0, rateIntervals: [{ rateBps: 1000 }], fxRate: 0.03, pointUsdValue: 1, items };
    const h = snapshotHash(base);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(snapshotHash({ ...base, rateIntervals: [{ rateBps: 1000 }].map((o) => Object.fromEntries(Object.entries(o).reverse())) })).toBe(h); // key order inside the intervals does not matter (jsonb reorders keys)
    expect(snapshotHash({ ...base, items: [...items].reverse().sort((x, y) => (x.userId < y.userId ? -1 : 1)) })).toBe(h);
    for (const change of [
      { quarter: '2026Q2' },
      { poolCents: 3001n },
      { remainderCents: 1n },
      { taxBps: 1 },
      { rateIntervals: [{ rateBps: 1001 }] },
      { fxRate: 0.031 },
      { pointUsdValue: 1.1 },
      { items: [items[0]] },
      { items: items.map((i, n) => (n ? { ...i, slots: 3 } : i)) },
    ]) {
      expect(snapshotHash({ ...base, ...change })).not.toBe(h);
    }
  });
});
