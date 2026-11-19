import { cumulativeShare, fromCents, toCents } from './refund-reversal-math';

describe('refund-reversal-math (C1-1, INV-B / INV-C)', () => {
  it('floors once on the cumulative value and returns the whole base at 100%', () => {
    expect(cumulativeShare(3100n, 1n, 3n)).toBe(1033n); // floor(1033.33)
    expect(cumulativeShare(3100n, 2n, 3n)).toBe(2066n); // floor(2066.66)
    expect(cumulativeShare(3100n, 3n, 3n)).toBe(3100n);
    expect(cumulativeShare(3100n, 4n, 3n)).toBe(3100n); // over-refund clamps
    expect(cumulativeShare(0n, 1n, 2n)).toBe(0n);
    expect(cumulativeShare(100n, 0n, 2n)).toBe(0n);
    expect(cumulativeShare(100n, 1n, 0n)).toBe(0n);
  });

  it('is exact beyond 2^53 (no float anywhere)', () => {
    const base = 9_007_199_254_740_993n;
    expect(cumulativeShare(base, 1n, 2n)).toBe(4_503_599_627_370_496n);
  });

  it('is monotone and never above the base for every prefix of any partial sequence', () => {
    const base = 3877n;
    const total = 100_000n;
    // a deterministic pseudo random walk of refunds, no Math.random
    let refunded = 0n;
    let prev = 0n;
    let seed = 12345n;
    while (refunded < total) {
      seed = (seed * 6364136223846793005n + 1442695040888963407n) % 18446744073709551616n;
      refunded += 1n + (seed % 9000n);
      const cum = cumulativeShare(base, refunded, total);
      expect(cum).toBeGreaterThanOrEqual(prev);
      expect(cum).toBeLessThanOrEqual(base);
      prev = cum;
    }
    expect(prev).toBe(base);
  });

  it('toCents / fromCents round trip plain 2-decimal strings', () => {
    expect(toCents('12.3')).toBe(1230n);
    expect(toCents('0.07')).toBe(7n);
    expect(toCents(12.34)).toBe(1234n);
    expect(fromCents(1234n)).toBe('12.34');
    expect(fromCents(7n)).toBe('0.07');
    expect(fromCents(0n)).toBe('0.00');
  });
});
