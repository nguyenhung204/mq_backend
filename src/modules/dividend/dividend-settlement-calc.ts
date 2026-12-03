import { createHash } from 'crypto';
import { convertCommissionTwdToPoints } from '../commission/points-conversion';

/**
 * C5: pure money helpers of the dividend settlement. The invariant lives in BigInt TWD cents; points are derived once, at
 * the snapshot, with the existing TWD -> points rule and the fx rate / peg captured for the whole quarter.
 */
export type SettlementItemStatus = 'PENDING' | 'SKIPPED_ZERO';

export interface SnapshotAccount {
  userId: string;
  slots: number;
  /** whole TWD (the report floors every share to a whole TWD) */
  shareNtd: number;
}

export interface SnapshotItem {
  userId: string;
  slots: number;
  amountTwdCents: bigint;
  /** whole points (written with 2 decimals), exactly what the wallet transaction will carry */
  points: string;
  status: SettlementItemStatus;
}

/** points for an amount of TWD cents, truncated to whole points by the commission rule (MQ-03) */
export function pointsForCents(cents: bigint, fxRateTwdUsd: number, pointUsdValue: number): string {
  if (cents < 0n) throw new RangeError('amount must not be negative');
  const points = convertCommissionTwdToPoints(Number(cents) / 100, fxRateTwdUsd, 0, pointUsdValue);
  if (!Number.isFinite(points) || points < 0) throw new RangeError('points must be finite and not negative');
  return points.toFixed(2);
}

/**
 * Items of a snapshot, sorted by user id. An account whose share is 0 TWD, or whose share is worth less than one point, is
 * SKIPPED_ZERO from the start (it gets a line, never a credit); everything else is PENDING.
 */
export function buildSnapshotItems(accounts: SnapshotAccount[], fxRateTwdUsd: number, pointUsdValue: number): SnapshotItem[] {
  return [...accounts]
    .sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0))
    .map((a) => {
      if (!Number.isSafeInteger(a.shareNtd) || a.shareNtd < 0) throw new RangeError('share must be a whole non-negative TWD amount');
      const amountTwdCents = BigInt(a.shareNtd) * 100n;
      const points = pointsForCents(amountTwdCents, fxRateTwdUsd, pointUsdValue);
      return {
        userId: a.userId,
        slots: a.slots,
        amountTwdCents,
        points,
        status: amountTwdCents === 0n || Number(points) === 0 ? 'SKIPPED_ZERO' : 'PENDING',
      } satisfies SnapshotItem;
    });
}

/** INV-D3: sum(items) + remainder = pool, in BigInt cents. */
export function isBalanced(poolCents: bigint, remainderCents: bigint, itemCents: Array<bigint | string>): boolean {
  if (poolCents < 0n || remainderCents < 0n || remainderCents > poolCents) return false;
  let sum = 0n;
  for (const c of itemCents) {
    const v = BigInt(c);
    if (v < 0n) return false;
    sum += v;
  }
  return sum + remainderCents === poolCents;
}

/** JSON with the keys of every object sorted: the same figures hash the same whatever order jsonb gives them back in */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical((value as Record<string, unknown>)[k])]));
  }
  return value;
}

/** sha256 over a canonical (key order fixed) rendering of everything the snapshot froze. */
export function snapshotHash(s: {
  quarter: string;
  poolCents: bigint;
  remainderCents: bigint;
  taxBps: number;
  rateIntervals: unknown;
  fxRate: number;
  pointUsdValue: number;
  items: SnapshotItem[];
}): string {
  const canon = JSON.stringify({
    quarter: s.quarter,
    poolCents: s.poolCents.toString(),
    remainderCents: s.remainderCents.toString(),
    taxBps: s.taxBps,
    rateIntervals: canonical(s.rateIntervals),
    fxRate: s.fxRate,
    pointUsdValue: s.pointUsdValue,
    items: s.items.map((i) => [i.userId, i.slots, i.amountTwdCents.toString(), i.points, i.status]),
  });
  return createHash('sha256').update(canon).digest('hex');
}
