import { DEFAULT_POINT_USD_VALUE } from '../../common/constants/wallet.constants';

/**
 * Convert commission TWD payout to wallet POINTS.
 *
 * points = round((commissionTwd * rateTwdToUsd) / pointUsdValue, decimalPlaces)
 *
 * Wallet ledger stores the POINTS amount; meta.currency = 'PTS'.
 * `pointUsdValue` defaults to 0.99999 and is overridden by active finance config.
 */
export { DEFAULT_POINT_USD_VALUE };
/** @deprecated Use DEFAULT_POINT_USD_VALUE — kept for existing imports. */
export const POINT_USD_VALUE = DEFAULT_POINT_USD_VALUE;

export function resolvePointUsdValue(value: number | string | null | undefined): number {
  const n = typeof value === 'string' ? Number(value) : value;
  if (typeof n === 'number' && Number.isFinite(n) && n > 0) {
    return n;
  }
  return DEFAULT_POINT_USD_VALUE;
}

export function convertCommissionTwdToPoints(
  commissionTwd: number,
  rateTwdToUsd: number,
  decimalPlaces = 2,
  pointUsdValue = DEFAULT_POINT_USD_VALUE,
): number {
  const peg = resolvePointUsdValue(pointUsdValue);
  if (!(commissionTwd > 0) || !(rateTwdToUsd > 0) || !(peg > 0)) {
    return 0;
  }
  const raw = (commissionTwd * rateTwdToUsd) / peg;
  const factor = 10 ** decimalPlaces;
  return Math.round(raw * factor) / factor;
}

/** Inverse of convertCommissionTwdToPoints — withdraw points → fiat TWD. */
export function convertPointsToTwd(
  points: number,
  rateTwdToUsd: number,
  decimalPlaces = 2,
  pointUsdValue = DEFAULT_POINT_USD_VALUE,
): number {
  const peg = resolvePointUsdValue(pointUsdValue);
  if (!(points > 0) || !(rateTwdToUsd > 0) || !(peg > 0)) {
    return 0;
  }
  const raw = (points * peg) / rateTwdToUsd;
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
