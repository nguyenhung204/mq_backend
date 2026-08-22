import {
  convertCommissionTwdToPoints,
  convertPointsToTwd,
  POINT_USD_VALUE,
} from './points-conversion';

describe('convertCommissionTwdToPoints', () => {
  it('converts using rateTwdToUsd / POINT_USD_VALUE', () => {
    const commissionTwd = 1000;
    const rate = 0.031;
    const expected =
      Math.round(((commissionTwd * rate) / POINT_USD_VALUE) * 100) / 100;
    expect(convertCommissionTwdToPoints(commissionTwd, rate)).toBe(expected);
  });

  it('returns 0 for non-positive inputs', () => {
    expect(convertCommissionTwdToPoints(0, 0.031)).toBe(0);
    expect(convertCommissionTwdToPoints(100, 0)).toBe(0);
    expect(convertCommissionTwdToPoints(-1, 0.031)).toBe(0);
    expect(convertCommissionTwdToPoints(100, -0.031)).toBe(0);
    expect(convertCommissionTwdToPoints(Number.NaN, 0.031)).toBe(0);
    expect(convertCommissionTwdToPoints(100, Number.NaN)).toBe(0);
  });

  it('respects decimalPlaces', () => {
    const points = convertCommissionTwdToPoints(100, 0.031, 4);
    const raw = (100 * 0.031) / POINT_USD_VALUE;
    expect(points).toBe(Math.round(raw * 10000) / 10000);
  });

  it('matches seed FX example: 180 TWD @ 0.031 → 5.58 PTS', () => {
    // seed-demo referral: 180 TWD → round((180*0.031)/0.99999, 2) = 5.58
    expect(convertCommissionTwdToPoints(180, 0.031)).toBe(5.58);
  });

  it('handles tiny commissions without going negative', () => {
    const pts = convertCommissionTwdToPoints(0.01, 0.031);
    expect(pts).toBeGreaterThanOrEqual(0);
    expect(pts).toBe(
      Math.round(((0.01 * 0.031) / POINT_USD_VALUE) * 100) / 100,
    );
  });

  it('handles large commissions without precision blow-up', () => {
    const twd = 1_000_000;
    const rate = 0.031;
    const pts = convertCommissionTwdToPoints(twd, rate);
    expect(pts).toBe(
      Math.round(((twd * rate) / POINT_USD_VALUE) * 100) / 100,
    );
  });

  it('is ~1:1 with USD when rate implies 1 TWD→USD mapping via peg', () => {
    // 1 PTS ≈ 0.99999 USD; at rate 0.031, 1 USD ≈ 32.258 TWD
    const oneUsdInTwd = POINT_USD_VALUE / 0.031;
    const pts = convertCommissionTwdToPoints(oneUsdInTwd, 0.031);
    expect(pts).toBeCloseTo(1, 2);
  });
});

describe('convertPointsToTwd', () => {
  it('returns 0 for non-positive inputs', () => {
    expect(convertPointsToTwd(0, 0.031)).toBe(0);
    expect(convertPointsToTwd(10, 0)).toBe(0);
    expect(convertPointsToTwd(-5, 0.031)).toBe(0);
    expect(convertPointsToTwd(10, -0.031)).toBe(0);
  });

  it('converts 1 PTS at seed FX to ≈ 32.26 TWD', () => {
    // (1 * 0.99999) / 0.031 = 32.2577… → 32.26
    expect(convertPointsToTwd(1, 0.031)).toBe(32.26);
  });

  it('converts withdraw amount used in notifications', () => {
    expect(convertPointsToTwd(5.58, 0.031)).toBeCloseTo(180, 0);
  });

  it('respects decimalPlaces', () => {
    const twd = convertPointsToTwd(1, 0.031, 4);
    const raw = (1 * POINT_USD_VALUE) / 0.031;
    expect(twd).toBe(Math.round(raw * 10000) / 10000);
  });
});

describe('points ↔ TWD round-trip', () => {
  const rates = [0.02, 0.031, 0.05, 0.1];

  it.each(rates)('round-trips at rate %p within 1 TWD', (rate) => {
    for (const twd of [1, 10, 100, 180, 2000, 28000]) {
      const pts = convertCommissionTwdToPoints(twd, rate);
      const back = convertPointsToTwd(pts, rate);
      expect(back).toBeCloseTo(twd, 0);
    }
  });

  it('round-trips points → TWD → points for withdraw snapshot', () => {
    for (const pts of [0.01, 1, 5.58, 100, 874.21]) {
      const twd = convertPointsToTwd(pts, 0.031);
      const back = convertCommissionTwdToPoints(twd, 0.031);
      // 2dp rounding on both hops can drift by a cent of PTS
      expect(Math.abs(back - pts)).toBeLessThanOrEqual(0.02);
    }
  });

  it('changing FX changes both directions monotonically', () => {
    const twd = 1000;
    const low = convertCommissionTwdToPoints(twd, 0.02);
    const high = convertCommissionTwdToPoints(twd, 0.04);
    expect(high).toBeGreaterThan(low);

    const pts = 10;
    const twdLowRate = convertPointsToTwd(pts, 0.02); // weaker USD/TWD → more TWD
    const twdHighRate = convertPointsToTwd(pts, 0.04);
    expect(twdLowRate).toBeGreaterThan(twdHighRate);
  });

  it('uses configured pointUsdValue instead of default 0.99999', () => {
    const defaultPts = convertCommissionTwdToPoints(180, 0.031);
    const cheapPts = convertCommissionTwdToPoints(180, 0.031, 2, 0.5);
    expect(cheapPts).toBeGreaterThan(defaultPts);
    expect(cheapPts).toBe(Math.round(((180 * 0.031) / 0.5) * 100) / 100);
    expect(convertPointsToTwd(cheapPts, 0.031, 2, 0.5)).toBeCloseTo(180, 0);
  });
});
