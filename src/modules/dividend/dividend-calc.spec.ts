import {
  addDays,
  assignSalesToIntervals,
  buildRateIntervals,
  calculateDividend,
  DEFAULT_DIVIDEND_RATE_BPS,
  excludeTaxCents,
  rateOn,
} from './dividend-calc';

const NTD = (n: number) => n * 100; // cents

describe('calculateDividend (R2d, integer cents)', () => {
  it('doc example: 1,000,000 NTD x 10% = 100,000 NTD; 5 of 100 slots = 5,000 NTD', () => {
    const r = calculateDividend({
      intervals: [{ rateBps: 1000, salesBaseCents: NTD(1_000_000) }],
      accounts: [
        { userId: 'A', slots: 5 },
        { userId: 'rest', slots: 95 },
      ],
    });
    expect(r.poolCents).toBe(NTD(100_000));
    expect(r.totalSlots).toBe(100);
    expect(r.shares.find((s) => s.userId === 'A')?.shareNtd).toBe(5_000);
    expect(r.remainderCents).toBe(0);
  });

  it('doc example: 100 SLOTS, not 100 accounts (A has 5 of 100 slots even with two accounts)', () => {
    const r = calculateDividend({
      intervals: [{ rateBps: 1000, salesBaseCents: NTD(1_000_000) }],
      accounts: [
        { userId: 'A', slots: 5 },
        { userId: 'B', slots: 95 },
      ],
    });
    expect(r.shares.map((s) => s.shareNtd)).toEqual([5_000, 95_000]);
  });

  it('mid-quarter rate change: 10% until 14/05, 12% from 15/05 (two intervals, summed)', () => {
    const r = calculateDividend({
      intervals: [
        { rateBps: 1000, salesBaseCents: NTD(600_000) },
        { rateBps: 1200, salesBaseCents: NTD(400_000) },
      ],
      accounts: [{ userId: 'A', slots: 1 }],
    });
    expect(r.intervalPoolCents).toEqual([NTD(60_000), NTD(48_000)]);
    expect(r.poolCents).toBe(NTD(108_000));
    expect(r.shares[0].shareNtd).toBe(108_000);
  });

  it('no valid slots: the fund is 0 (raw pool still reported separately)', () => {
    const r = calculateDividend({
      intervals: [{ rateBps: 1000, salesBaseCents: NTD(1_000_000) }],
      accounts: [
        { userId: 'A', slots: 0 },
      ],
    });
    expect(r.poolCents).toBe(0);
    expect(r.rawPoolCents).toBe(NTD(100_000));
    expect(r.shares).toEqual([]);
    expect(r.remainderCents).toBe(0);
    expect(calculateDividend({ intervals: [], accounts: [] }).poolCents).toBe(0);
  });

  it('floors every share to whole NTD and reports the leftover as the remainder', () => {
    const r = calculateDividend({
      intervals: [{ rateBps: 1000, salesBaseCents: NTD(1_000_000) }],
      accounts: [
        { userId: 'A', slots: 1 },
        { userId: 'B', slots: 1 },
        { userId: 'C', slots: 1 },
      ],
    });
    expect(r.shares.map((s) => s.shareNtd)).toEqual([33_333, 33_333, 33_333]);
    expect(r.remainderCents).toBe(100); // 1.00 NTD
  });

  it('1,234.99 NTD becomes 1,234 NTD, the 0.99 is the remainder line', () => {
    const r = calculateDividend({
      intervals: [{ rateBps: 10_000, salesBaseCents: 123_499 }],
      accounts: [{ userId: 'A', slots: 1 }],
    });
    expect(r.shares[0].shareNtd).toBe(1_234);
    expect(r.remainderCents).toBe(99);
  });

  it('sub-cent amounts of a rate are floored per interval (no float arithmetic)', () => {
    const r = calculateDividend({
      intervals: [{ rateBps: 750, salesBaseCents: 333 }], // 24.975 cents -> 24
      accounts: [{ userId: 'A', slots: 1 }],
    });
    expect(r.intervalPoolCents).toEqual([24]);
    expect(r.poolCents).toBe(24);
    expect(r.shares[0].shareNtd).toBe(0);
    expect(r.remainderCents).toBe(24);
  });

  it('values past 2^53 in the intermediate product do not lose precision', () => {
    const base = 9_000_000_000_000_000 / 1; // 9e15 cents ~ 9e13 NTD, near the safe limit
    const r = calculateDividend({
      intervals: [{ rateBps: 3333, salesBaseCents: base }],
      accounts: [
        { userId: 'A', slots: 999_999 },
        { userId: 'B', slots: 1 },
      ],
    });
    expect(r.poolCents).toBe(Number((BigInt(base) * 3333n) / 10_000n));
    const dist = r.shares.reduce((a, s) => a + s.shareNtd * 100, 0);
    expect(dist + r.remainderCents).toBe(r.poolCents);
  });

  it('rejects non-integer / negative / unsafe inputs instead of rounding them', () => {
    const bad = (salesBaseCents: number, slots = 1, rateBps = 1000) => () =>
      calculateDividend({ intervals: [{ rateBps, salesBaseCents }], accounts: [{ userId: 'A', slots }] });
    expect(bad(1.5)).toThrow(RangeError);
    expect(bad(-1)).toThrow(RangeError);
    expect(bad(Number.NaN)).toThrow(RangeError);
    expect(bad(Number.MAX_SAFE_INTEGER + 1)).toThrow(RangeError);
    expect(bad(100, -1)).toThrow(RangeError);
    expect(bad(100, 1.5)).toThrow(RangeError);
    expect(bad(100, 1, 10_001)).toThrow(RangeError);
  });

  it('INV3: sum(shares) + remainder == pool exactly, for a deterministic spread of inputs', () => {
    let seed = 12345; // fixed LCG, no randomness between runs
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let i = 0; i < 400; i++) {
      const intervals = Array.from({ length: 1 + next(3) }, () => ({
        rateBps: next(10_001),
        salesBaseCents: next(5_000_000_000),
      }));
      const accounts = Array.from({ length: next(8) }, (_, k) => ({ userId: `u${k}`, slots: next(40) }));
      const r = calculateDividend({ intervals, accounts });
      const distributed = r.shares.reduce((a, s) => a + s.shareNtd * 100, 0);
      expect(distributed + r.remainderCents).toBe(r.poolCents);
      expect(r.remainderCents).toBeGreaterThanOrEqual(0);
      expect(r.poolCents).toBe(r.totalSlots === 0 ? 0 : r.rawPoolCents);
      // each share is the floor of its proportional part
      for (const s of r.shares) {
        expect(BigInt(s.shareNtd) * 100n * BigInt(r.totalSlots)).toBeLessThanOrEqual(BigInt(r.poolCents) * BigInt(s.slots));
        expect((BigInt(s.shareNtd) + 1n) * 100n * BigInt(r.totalSlots)).toBeGreaterThan(BigInt(r.poolCents) * BigInt(s.slots));
      }
    }
  });
});

describe('rate selection by reward date (R2b)', () => {
  const rows = [
    { id: 'r12', seq: 2, rateBps: 1200, effectiveDate: '2026-05-15' },
    { id: 'r8', seq: 3, rateBps: 800, effectiveDate: '2026-08-01' },
  ];

  it('default 10% with no history', () => {
    expect(rateOn('2026-05-01', [])).toEqual({ rateBps: DEFAULT_DIVIDEND_RATE_BPS, rateId: null });
  });

  it('10% until 14/05, 12% from 15/05, 8% from 01/08', () => {
    expect(rateOn('2026-05-14', rows).rateBps).toBe(1000);
    expect(rateOn('2026-05-15', rows).rateBps).toBe(1200);
    expect(rateOn('2026-07-31', rows).rateBps).toBe(1200);
    expect(rateOn('2026-08-01', rows).rateBps).toBe(800);
  });

  it('two rows for one future date: the later seq wins', () => {
    const dup = [...rows, { id: 'fix', seq: 9, rateBps: 1100, effectiveDate: '2026-05-15' }];
    expect(rateOn('2026-05-20', dup)).toEqual({ rateBps: 1100, rateId: 'fix' });
  });

  it('splits Q2 into two intervals at the effective date and merges equal neighbours', () => {
    const iv = buildRateIntervals('2026-04-01', '2026-06-30', rows);
    expect(iv).toEqual([
      { from: '2026-04-01', to: '2026-05-14', rateBps: 1000, rateId: null },
      { from: '2026-05-15', to: '2026-06-30', rateBps: 1200, rateId: 'r12' },
    ]);
    // a rate row dated before the quarter that equals the default is not an extra interval break
    expect(buildRateIntervals('2026-04-01', '2026-06-30', [])).toEqual([
      { from: '2026-04-01', to: '2026-06-30', rateBps: 1000, rateId: null },
    ]);
  });

  it('a rate effective on the first day of the quarter yields one interval with that rate', () => {
    const iv = buildRateIntervals('2026-04-01', '2026-06-30', [{ id: 'x', seq: 1, rateBps: 500, effectiveDate: '2026-04-01' }]);
    expect(iv).toEqual([{ from: '2026-04-01', to: '2026-06-30', rateBps: 500, rateId: 'x' }]);
  });

  it('assigns each order day to the interval that contains it; the boundary day goes to the new rate', () => {
    const iv = buildRateIntervals('2026-04-01', '2026-06-30', rows);
    const out = assignSalesToIntervals(
      [
        { date: '2026-05-14', salesBaseCents: NTD(100), orderCount: 1 },
        { date: '2026-05-15', salesBaseCents: NTD(200), orderCount: 2 },
        { date: '2026-06-30', salesBaseCents: NTD(300), orderCount: 3 },
      ],
      iv,
    );
    expect(out.map((o) => [o.salesBaseCents, o.orderCount])).toEqual([
      [NTD(100), 1],
      [NTD(500), 5],
    ]);
    expect(() => assignSalesToIntervals([{ date: '2026-07-01', salesBaseCents: 1, orderCount: 1 }], iv)).toThrow(RangeError);
  });

  it('addDays crosses month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
  });
});

describe('excludeTaxCents (C1-8, tax-inclusive prices)', () => {
  it('rate 0 leaves the base unchanged', () => {
    for (const v of [0, 1, 99, 123_456_789]) expect(excludeTaxCents(v, 0)).toBe(v);
  });

  it('5%: 1050.00 -> 1000.00; the fraction is dropped to whole TWD (1000.00 -> 952.00, not 952.38)', () => {
    expect(excludeTaxCents(105_000, 500)).toBe(100_000);
    expect(excludeTaxCents(100_000, 500)).toBe(95_200);
    expect(excludeTaxCents(10, 500)).toBe(0);
  });

  it('never above the input, monotone in the base, decreasing in the rate', () => {
    let prev = 0;
    for (let v = 0; v <= 2000; v += 7) {
      const x = excludeTaxCents(v, 525);
      expect(x).toBeLessThanOrEqual(v);
      expect(x).toBeGreaterThanOrEqual(prev);
      prev = x;
      expect(excludeTaxCents(v, 1000)).toBeLessThanOrEqual(excludeTaxCents(v, 500));
    }
  });

  it('exact beyond 2^53 intermediate products (BigInt)', () => {
    expect(excludeTaxCents(9_000_000_000_000_000, 1)).toBe(Number(((9_000_000_000_000_000n * 100n) / 10001n) * 100n));
  });

  it('rejects non integers, negatives and a rate above 100%', () => {
    expect(() => excludeTaxCents(1.5, 500)).toThrow(RangeError);
    expect(() => excludeTaxCents(-1, 500)).toThrow(RangeError);
    expect(() => excludeTaxCents(100, 10_001)).toThrow(RangeError);
  });
});
