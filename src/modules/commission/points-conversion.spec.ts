import {
  convertCommissionTwdToPoints,
  convertPointsToTwd,
  POINT_USD_VALUE,
} from './points-conversion';

describe('convertCommissionTwdToPoints', () => {
  it('converts using rateTwdToUsd / POINT_USD_VALUE', () => {
    const commissionTwd = 1000;
    const rate = 0.031;
    const expected = Math.floor((commissionTwd * rate) / POINT_USD_VALUE); // MQ-03: whole points, cut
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
    expect(points).toBe(Math.floor(raw * 10000) / 10000);
  });

  it('matches seed FX example: 180 TWD @ 0.031 → 5.58 → 5 PTS', () => {
    // seed-demo referral: 180 TWD → floor((180*0.031)/0.99999) = 5
    expect(convertCommissionTwdToPoints(180, 0.031)).toBe(5);
  });

  it('handles tiny commissions without going negative', () => {
    const pts = convertCommissionTwdToPoints(0.01, 0.031);
    expect(pts).toBeGreaterThanOrEqual(0);
    expect(pts).toBe(0);
  });

  it('handles large commissions without precision blow-up', () => {
    const twd = 1_000_000;
    const rate = 0.031;
    const pts = convertCommissionTwdToPoints(twd, rate);
    expect(pts).toBe(Math.floor((twd * rate) / POINT_USD_VALUE));
  });

  it('one point needs a little over 32.25 TWD at rate 0.031', () => {
    // 1 PTS ≈ 0.99999 USD; at rate 0.031, 1 USD ≈ 32.258 TWD
    expect(convertCommissionTwdToPoints(32.25, 0.031)).toBe(0);
    expect(convertCommissionTwdToPoints(32.26, 0.031)).toBe(1);
  });
});

describe('convertPointsToTwd', () => {
  it('returns 0 for non-positive inputs', () => {
    expect(convertPointsToTwd(0, 0.031)).toBe(0);
    expect(convertPointsToTwd(10, 0)).toBe(0);
    expect(convertPointsToTwd(-5, 0.031)).toBe(0);
    expect(convertPointsToTwd(10, -0.031)).toBe(0);
  });

  it('converts 1 PTS at seed FX to 32 TWD (cut, MQ-07)', () => {
    // (1 * 0.99999) / 0.031 = 32.2577… → 32
    expect(convertPointsToTwd(1, 0.031)).toBe(32);
  });

  it('converts withdraw amount used in notifications', () => {
    expect(convertPointsToTwd(5.58, 0.031)).toBe(179); // 179.998… is never rounded up
  });

  it('cuts exactly: a float error never loses a unit', () => {
    expect(convertPointsToTwd(29, 1, 1)).toBe(29);
    expect(convertPointsToTwd(100, 0.29, 0.29)).toBe(100);
  });
});

describe('points ↔ TWD round-trip', () => {
  const rates = [0.02, 0.031, 0.05, 0.1];

  it.each(rates)('round-trip at rate %p loses less than one point and never gains', (rate) => {
    for (const twd of [1, 10, 100, 180, 2000, 28000]) {
      const pts = convertCommissionTwdToPoints(twd, rate);
      const back = convertPointsToTwd(pts, rate);
      expect(back).toBeLessThanOrEqual(twd + 0.005);
      expect(twd - back).toBeLessThan(convertPointsToTwd(1, rate) + 2); // one point + the cut TWD
    }
  });

  it('round-trips points → TWD → points for withdraw snapshot', () => {
    for (const pts of [1, 5, 100, 874]) {
      const twd = convertPointsToTwd(pts, 0.031);
      const back = convertCommissionTwdToPoints(twd, 0.031);
      // the TWD hop cuts to whole units; cutting to whole points can then lose at most one point, never gain
      expect(pts - back).toBeGreaterThanOrEqual(0);
      expect(pts - back).toBeLessThanOrEqual(1);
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
    expect(convertPointsToTwd(cheapPts, 0.031, 0.5)).toBe(180);
  });
});
