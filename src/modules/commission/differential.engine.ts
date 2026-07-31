/**
 * Pure differential ("ăn chênh lệch") engine.
 * `chainRanks` = ranks from seller (index 0) up to root (last).
 * Returns payout for each node: volume * max(0, my% - max% already paid below).
 */

/** Default hardcoded table (fallback when DB config not loaded). */
const DEFAULT_TEAM_TABLE: Record<number, number> = {
  1: 0,
  2: 0,
  3: 0.02,
  4: 0.04,
  5: 0.06,
  6: 0.08,
  7: 0.1,
  8: 0.11,
  9: 0.12,
  10: 0.13,
};

const DEFAULT_REFERRAL_TABLE: Record<number, number> = {
  0: 0.05,
  1: 0.05,
  2: 0.05,
  3: 0.07,
  4: 0.08,
  5: 0.09,
  6: 0.1,
  7: 0.1,
  8: 0.1,
  9: 0.1,
  10: 0.1,
};

export type RateTable = Map<number, { team: number; referral: number }>;

export function teamPercentForRank(
  rank: number,
  rateTable?: RateTable,
): number {
  if (rateTable) {
    return rateTable.get(rank)?.team ?? 0;
  }
  return DEFAULT_TEAM_TABLE[rank] ?? 0;
}

export function referralPercentForRank(
  rank: number,
  rateTable?: RateTable,
): number {
  if (rateTable) {
    return rateTable.get(rank)?.referral ?? 0;
  }
  return DEFAULT_REFERRAL_TABLE[rank] ?? 0;
}

/**
 * Effective referral rate as fraction (0–1).
 * `overridePercent` is percent points (7.5 → 7.5%), null uses rank table.
 * Always capped at REFERRAL_RATE_CAP (10%).
 */
export function resolveReferralRate(
  rank: number,
  overridePercent: number | string | null | undefined,
  cap = 0.1,
  rateTable?: RateTable,
): number {
  let rate: number;
  if (overridePercent === null || overridePercent === undefined || overridePercent === '') {
    rate = referralPercentForRank(rank, rateTable);
  } else {
    rate = Number(overridePercent) / 100;
  }
  if (!Number.isFinite(rate) || rate < 0) return 0;
  return Math.min(rate, cap);
}

export interface DifferentialNodeResult {
  index: number;
  rank: number;
  rate: number;
  differential: number;
  pay: number;
}

/**
 * Bottom-up: for each upline, pay volume * (rate - maxPaidBelow).
 * chainRanks[0] is the buyer/seller whose volume is excluded from team base
 * when computing upline — callers pass only the upline chain (F1→…→root)
 * OR full path including self; when includeSelf=false (default), index 0
 * is treated as the volume source and gets pay=0.
 */
export function calcDifferential(
  chainRanks: number[],
  volume: number,
  opts: { includeSelf?: boolean; rateTable?: RateTable } = {},
): DifferentialNodeResult[] {
  const includeSelf = opts.includeSelf ?? false;
  const start = includeSelf ? 0 : 1;
  let maxPaidBelow = includeSelf
    ? 0
    : teamPercentForRank(chainRanks[0] ?? 1, opts.rateTable);

  const results: DifferentialNodeResult[] = [];
  for (let i = 0; i < chainRanks.length; i++) {
    const rank = chainRanks[i];
    const rate = teamPercentForRank(rank, opts.rateTable);
    if (i < start) {
      results.push({
        index: i,
        rank,
        rate,
        differential: 0,
        pay: 0,
      });
      continue;
    }
    const differential = Math.max(0, rate - maxPaidBelow);
    const pay = Number((volume * differential).toFixed(2));
    results.push({ index: i, rank, rate, differential, pay });
    if (rate > maxPaidBelow) {
      maxPaidBelow = rate;
    }
  }
  return results;
}

/** Two-node helper matching golden cases (me vs f1 under me). */
export function calcTwoNodeTeamPay(
  meRank: number,
  f1Rank: number,
  volume: number,
  rateTable?: RateTable,
): number {
  const meRate = teamPercentForRank(meRank, rateTable);
  const f1Rate = teamPercentForRank(f1Rank, rateTable);
  const diff = Math.max(0, meRate - f1Rate);
  return Number((volume * diff).toFixed(2));
}
