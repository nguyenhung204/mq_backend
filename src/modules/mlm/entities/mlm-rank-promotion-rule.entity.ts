import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

export type RankPromotionMode = 'qualify_orders' | 'f1_rank' | 'seller_granted';

@Entity({ name: 'mlm_rank_promotion_rules' })
export class MlmRankPromotionRule {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'from_rank', type: 'smallint' })
  fromRank: number;

  @Column({ name: 'to_rank', type: 'smallint' })
  toRank: number;

  @Column({ type: 'varchar', length: 32 })
  mode: RankPromotionMode;

  /** F1 must have mlmRank >= this value (f1_rank mode). Null for qualify_orders. */
  @Column({ name: 'required_f1_rank', type: 'smallint', nullable: true })
  requiredF1Rank: number | null;

  /** Number of F1s needed to satisfy this rule. */
  @Column({ type: 'smallint' })
  count: number;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive: boolean;
}
