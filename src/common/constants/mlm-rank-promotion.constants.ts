import { OrderStatus } from './order-status';

export type RankPromotionMode = 'qualify_orders' | 'f1_rank';

export type RankPromotionRule = {
  fromRank: number;
  toRank: number;
  mode: RankPromotionMode;
  /** F1 must have mlmRank >= this (f1_rank mode). */
  requiredF1Rank?: number;
  count: number;
};

/**
 * @deprecated Legacy hardcoded rules — kept only for reference.
 * Use `MlmRankPromotionRuleRepository` (DB table `mlm_rank_promotion_rules`) instead.
 */
export const RANK_PROMOTION_RULES: readonly RankPromotionRule[] = [
  { fromRank: 0, toRank: 1, mode: 'qualify_orders', count: 2 },
  { fromRank: 1, toRank: 2, mode: 'f1_rank', requiredF1Rank: 1, count: 2 },
  { fromRank: 2, toRank: 3, mode: 'f1_rank', requiredF1Rank: 2, count: 2 },
  { fromRank: 3, toRank: 4, mode: 'f1_rank', requiredF1Rank: 3, count: 2 },
  { fromRank: 4, toRank: 5, mode: 'f1_rank', requiredF1Rank: 4, count: 2 },
  { fromRank: 5, toRank: 6, mode: 'f1_rank', requiredF1Rank: 5, count: 2 },
  { fromRank: 6, toRank: 7, mode: 'f1_rank', requiredF1Rank: 6, count: 2 },
  { fromRank: 7, toRank: 8, mode: 'f1_rank', requiredF1Rank: 7, count: 3 },
  { fromRank: 8, toRank: 9, mode: 'f1_rank', requiredF1Rank: 8, count: 3 },
  { fromRank: 9, toRank: 10, mode: 'f1_rank', requiredF1Rank: 9, count: 2 },
] as const;

const QUALIFY_STATUSES = new Set<string>(Object.values(OrderStatus));

/** Order status that marks an F1 as counting toward Seller → NPP. */
export function getRankQualifyOrderStatus(
  raw = process.env.MLM_RANK_QUALIFY_ORDER_STATUS,
): OrderStatus {
  const value = (raw ?? OrderStatus.DELIVERED).trim().toUpperCase();
  if (!QUALIFY_STATUSES.has(value)) {
    return OrderStatus.DELIVERED;
  }
  return value as OrderStatus;
}

/**
 * @deprecated Use `MlmRankPromotionRuleRepository.findByFromRank()` instead.
 */
export function promotionRuleForRank(
  fromRank: number,
): RankPromotionRule | undefined {
  return RANK_PROMOTION_RULES.find((r) => r.fromRank === fromRank);
}
