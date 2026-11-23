import {
  allocateEvenlyMoney,
  allocateEvenlyMinor,
  mulHalfUpMoney,
  previousYearMonthUtc,
} from './money-alloc';

describe('money-alloc', () => {
  it('allocates 100.00 across 6 without exceeding pool', () => {
    const shares = allocateEvenlyMoney(100, 6);
    expect(shares.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 2);
    expect(Math.max(...shares)).toBeLessThanOrEqual(16.67);
  });

  it('allocates minor units exactly', () => {
    const parts = allocateEvenlyMinor(10000, 6);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(10000);
  });
});

describe('money-alloc edge cases', () => {
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

  it('allocateEvenlyMinor: returns [] for n <= 0', () => {
    expect(allocateEvenlyMinor(100, 0)).toEqual([]);
    expect(allocateEvenlyMinor(100, -3)).toEqual([]);
  });

  it('allocateEvenlyMinor: non-positive totals give n zeros', () => {
    expect(allocateEvenlyMinor(0, 3)).toEqual([0, 0, 0]);
    expect(allocateEvenlyMinor(-50, 2)).toEqual([0, 0]);
  });

  it('allocateEvenlyMinor: remainder goes to the first recipients, deterministically', () => {
    expect(allocateEvenlyMinor(10, 3)).toEqual([4, 3, 3]);
    expect(allocateEvenlyMinor(2, 5)).toEqual([1, 1, 0, 0, 0]);
    expect(allocateEvenlyMinor(10, 3)).toEqual(allocateEvenlyMinor(10, 3));
  });

  it('allocateEvenlyMinor invariant: exact sum, spread <= 1, no negatives', () => {
    for (let total = 0; total <= 250; total += 7) {
      for (let n = 1; n <= 13; n++) {
        const parts = allocateEvenlyMinor(total, n);
        expect(parts).toHaveLength(n);
        expect(sum(parts)).toBe(total);
        expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1);
        expect(Math.min(...parts)).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('allocateEvenlyMoney: 0.01 across 3 gives one cent to the first only', () => {
    expect(allocateEvenlyMoney(0.01, 3)).toEqual([0.01, 0, 0]);
  });

  it('allocateEvenlyMoney: 0.10 / 0.20 float-prone values keep exact cent sums', () => {
    // 0.1 + 0.2 is 0.30000000000000004 in binary floats.
    const shares = allocateEvenlyMoney(0.1 + 0.2, 3);
    expect(Math.round(sum(shares) * 100)).toBe(30);
  });

  it('allocateEvenlyMoney: shares never exceed the pool in cents, 2-dp output', () => {
    for (const pool of [0.01, 1, 99.99, 100, 1234.56, 0.1 + 0.2]) {
      for (const n of [1, 2, 3, 7, 11]) {
        const shares = allocateEvenlyMoney(pool, n);
        expect(Math.round(sum(shares) * 100)).toBe(Math.round(pool * 100));
        for (const s of shares) {
          expect(s).toBe(Number(s.toFixed(2)));
          expect(s).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });

  it('allocateEvenlyMoney: empty or zero pool', () => {
    expect(allocateEvenlyMoney(100, 0)).toEqual([]);
    expect(allocateEvenlyMoney(0, 2)).toEqual([0, 0]);
  });
});

describe('previousYearMonthUtc', () => {
  it('handles year rollover and regular months', () => {
    expect(previousYearMonthUtc('2026-01')).toBe('2025-12');
    expect(previousYearMonthUtc('2026-03')).toBe('2026-02');
    expect(previousYearMonthUtc('2026-12')).toBe('2026-11');
  });
});

describe('allocateEvenlyMoney rounds to the nearest cent (not floor)', () => {
  it.each([
    [1.15, 115],
    [19.99, 1999],
    [0.57, 57],
    [4.35, 435],
    [8.2, 820],
    [0.29, 29],
  ])('pool %p is %p cents in total', (pool, cents) => {
    const shares = allocateEvenlyMoney(pool, 1);
    expect(Math.round(shares[0] * 100)).toBe(cents);
    const split = allocateEvenlyMoney(pool, 3);
    expect(Math.round(split.reduce((a, b) => a + b, 0) * 100)).toBe(cents);
  });
});

describe('money-alloc input guards (garbage in -> [] out)', () => {
  it.each([NaN, Infinity, -Infinity])(
    'allocateEvenlyMinor total %p returns []',
    (t) => {
      expect(allocateEvenlyMinor(t, 3)).toEqual([]);
    },
  );

  it.each([NaN, Infinity, 2.5, -1, 0])(
    'allocateEvenlyMinor n %p returns []',
    (n) => {
      expect(allocateEvenlyMinor(100, n)).toEqual([]);
    },
  );

  it.each([NaN, Infinity, -Infinity])(
    'allocateEvenlyMoney pool %p returns []',
    (p) => {
      expect(allocateEvenlyMoney(p, 3)).toEqual([]);
    },
  );

  it.each([NaN, Infinity, 2.5])('allocateEvenlyMoney n %p returns []', (n) => {
    expect(allocateEvenlyMoney(10, n)).toEqual([]);
  });

  it('valid inputs are unchanged', () => {
    expect(allocateEvenlyMinor(10, 3)).toEqual([4, 3, 3]);
    expect(allocateEvenlyMoney(100, 6).reduce((a, b) => a + b, 0)).toBeCloseTo(
      100,
      2,
    );
  });
});

describe('mulHalfUpMoney (half-up on integer cents, default rule pending spec 13.6)', () => {
  it('rounds exact half cents UP, including the cases binary floats get wrong', () => {
    expect(mulHalfUpMoney(1234.5, 0.11)).toBe(135.8); // 135.795
    expect(mulHalfUpMoney(1235.75, 0.02)).toBe(24.72); // 24.715
    expect(mulHalfUpMoney(1234.5, 0.13)).toBe(160.49); // 160.485
    expect(mulHalfUpMoney(0.5, 0.01)).toBe(0.01); // 0.005
    expect(mulHalfUpMoney(1.15, 0.1)).toBe(0.12); // 0.115
    expect(mulHalfUpMoney(0.25, 0.02)).toBe(0.01); // 0.005
  });

  it('rounds non-ties to the nearest cent', () => {
    expect(mulHalfUpMoney(100, 0.0133)).toBe(1.33);
    expect(mulHalfUpMoney(100, 0.01334)).toBe(1.33);
    expect(mulHalfUpMoney(100, 0.01336)).toBe(1.34);
    expect(mulHalfUpMoney(0.01, 0.04)).toBe(0);
  });

  it('subtracts deduct exactly (0.13 - 0.1 is 0.03, not 0.030000000000000013)', () => {
    expect(mulHalfUpMoney(1000, 0.13, 0.1)).toBe(30);
    expect(mulHalfUpMoney(33.5, 0.13, 0.1)).toBe(1.01); // 1.005
  });

  it('handles 0, large and exponent-form numbers', () => {
    expect(mulHalfUpMoney(0, 0.1)).toBe(0);
    expect(mulHalfUpMoney(1000, 0)).toBe(0);
    expect(mulHalfUpMoney(1_000_000_000_000, 0.13)).toBe(130_000_000_000);
    expect(mulHalfUpMoney(123456789012.34, 0.02)).toBe(2469135780.25); // 2469135780.2468
    expect(mulHalfUpMoney(1e21, 0.1)).toBe(1e20);
    expect(mulHalfUpMoney(1e-7, 0.1)).toBe(0);
  });

  it('blocks the same inputs as before: rate not above deduct pays 0, negative keeps sign, NaN/Infinity pass through', () => {
    expect(mulHalfUpMoney(1000, 0.1, 0.13)).toBe(0);
    expect(mulHalfUpMoney(1000, 0.1, 0.1)).toBe(0);
    expect(mulHalfUpMoney(-1234.5, 0.11)).toBe(-135.8);
    expect(mulHalfUpMoney(NaN, 0.1)).toBeNaN();
    expect(mulHalfUpMoney(Infinity, 0.1)).toBe(Infinity);
    expect(mulHalfUpMoney(100, NaN)).toBeNaN();
  });

  it('matches the old toFixed formula on every non-tie across a large grid', () => {
    const rates = [0.02, 0.04, 0.06, 0.08, 0.1, 0.11, 0.12, 0.13, 0.025, 0.0125];
    let compared = 0;
    for (let cents = 0; cents <= 200000; cents += 7) {
      const amount = cents / 100;
      for (const rate of rates) {
        // exact product in millionths of a cent (all rates have <= 6 decimals): skip true ties, decided by the new rule on purpose
        const exactMicro = BigInt(cents) * BigInt(Math.round(rate * 1e6));
        const isTie = exactMicro % 1000000n === 500000n;
        if (isTie) continue;
        expect(mulHalfUpMoney(amount, rate)).toBe(Number((amount * rate).toFixed(2)));
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(200000);
  });

  it('TEAM calls with a deduct: every rank pair of the default table matches the old formula on non-ties', () => {
    const table = [0, 0, 0.02, 0.04, 0.06, 0.08, 0.1, 0.11, 0.12, 0.13];
    let compared = 0;
    for (let cents = 1; cents <= 300000; cents += 11) {
      const amount = cents / 100;
      for (const rate of table) {
        for (const deduct of table) {
          const net = Math.max(0, Math.round(rate * 100) - Math.round(deduct * 100)); // whole percent points
          // amount * net / 100 in cents = cents * net / 100: a tie when the remainder is exactly 50
          if ((cents * net) % 100 === 50) continue;
          expect(mulHalfUpMoney(amount, rate, deduct)).toBe(
            Number((amount * Math.max(0, rate - deduct)).toFixed(2)),
          );
          compared++;
        }
      }
    }
    expect(compared).toBeGreaterThan(100000);
  });
});
