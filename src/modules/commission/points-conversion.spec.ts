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
  });

  it('respects decimalPlaces', () => {
    const points = convertCommissionTwdToPoints(100, 0.031, 4);
    const raw = (100 * 0.031) / POINT_USD_VALUE;
    expect(points).toBe(Math.round(raw * 10000) / 10000);
  });

  it('round-trips points back to roughly same TWD', () => {
    const points = convertCommissionTwdToPoints(100, 0.031);
    expect(convertPointsToTwd(points, 0.031)).toBeCloseTo(100, 0);
  });
});
