/**
 * Convert commission TWD payout to wallet POINTS.
 *
 * points = round((commissionTwd * rateTwdToUsd) / POINT_USD_VALUE, decimalPlaces)
 *
 * Wallet ledger stores the POINTS amount; meta.currency = 'PTS'.
 */
export const POINT_USD_VALUE = 0.99999;

export function convertCommissionTwdToPoints(
  commissionTwd: number,
  rateTwdToUsd: number,
  decimalPlaces = 2,
): number {
  if (!(commissionTwd > 0) || !(rateTwdToUsd > 0)) {
    return 0;
  }
  const raw = (commissionTwd * rateTwdToUsd) / POINT_USD_VALUE;
  const factor = 10 ** decimalPlaces;
  return Math.round(raw * factor) / factor;
}

/** Inverse of convertCommissionTwdToPoints — withdraw points → fiat TWD. */
export function convertPointsToTwd(
  points: number,
  rateTwdToUsd: number,
  decimalPlaces = 2,
): number {
  if (!(points > 0) || !(rateTwdToUsd > 0)) {
    return 0;
  }
  const raw = (points * POINT_USD_VALUE) / rateTwdToUsd;
  const factor = 10 ** decimalPlaces;
  return Math.round(raw * factor) / factor;
}

export type PointsConversionMeta = {
  payoutAmountTwd: number;
  points: number;
  fxRateTwdUsd: number;
  pointUsdValue: number;
  currency: 'PTS';
};
