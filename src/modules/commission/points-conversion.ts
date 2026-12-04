import { DEFAULT_POINT_USD_VALUE } from '../../common/constants/wallet.constants';
import { toDecimalParts, truncWholeProduct } from './money-alloc';

/**
 * Convert commission TWD payout to wallet POINTS.
 *
 * points = floor((commissionTwd * rateTwdToUsd) / pointUsdValue, decimalPlaces)
 * MQ-03: wallet points are whole numbers and truncated, never rounded up (decimalPlaces 2 is only used to report the cut-off part).
 *
 * Wallet ledger stores the POINTS amount; meta.currency = 'PTS'.
 * `pointUsdValue` defaults to 0.99999 and is overridden by active finance config.
 */
export { DEFAULT_POINT_USD_VALUE };
/** @deprecated Use DEFAULT_POINT_USD_VALUE — kept for existing imports. */
export const POINT_USD_VALUE = DEFAULT_POINT_USD_VALUE;

export function resolvePointUsdValue(value: unknown): number {
  const n = typeof value === 'string' ? Number(value) : value;
  if (typeof n === 'number' && Number.isFinite(n) && n > 0) {
    return n;
  }
  return DEFAULT_POINT_USD_VALUE;
}

export function convertCommissionTwdToPoints(
  commissionTwd: number,
  rateTwdToUsd: number,
  decimalPlaces = 0,
  pointUsdValue = DEFAULT_POINT_USD_VALUE,
): number {
  const peg = resolvePointUsdValue(pointUsdValue);
  if (!(commissionTwd > 0) || !(rateTwdToUsd > 0) || !(peg > 0)) {
    return 0;
  }
  // exact integer division on the decimal strings: no binary-float error can move the cut
  const a = toDecimalParts(commissionTwd);
  const r = toDecimalParts(rateTwdToUsd);
  const p = toDecimalParts(peg);
  const units =
    (a.digits * r.digits * 10n ** BigInt(p.scale + decimalPlaces)) /
    (p.digits * 10n ** BigInt(a.scale + r.scale));
  return Number(units) / 10 ** decimalPlaces;
}

/** Inverse of convertCommissionTwdToPoints — withdraw points → fiat TWD, cut to whole TWD (MQ-07). */
export function convertPointsToTwd(
  points: number,
  rateTwdToUsd: number,
  pointUsdValue = DEFAULT_POINT_USD_VALUE,
): number {
  const peg = resolvePointUsdValue(pointUsdValue);
  if (!(points > 0) || !(rateTwdToUsd > 0) || !(peg > 0)) {
    return 0;
  }
  return truncWholeProduct(points, peg, rateTwdToUsd);
}

export type PointsConversionMeta = {
  payoutAmountTwd: number;
  points: number;
  fxRateTwdUsd: number;
  pointUsdValue: number;
  currency: 'PTS';
};
