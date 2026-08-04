import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  MlmRankPromotionRule,
  RankPromotionMode,
} from './entities/mlm-rank-promotion-rule.entity';

/** Default seed data — matches the legacy hardcoded RANK_PROMOTION_RULES. */
const DEFAULT_RULES: Array<{
  fromRank: number;
  toRank: number;
  mode: RankPromotionMode;
  requiredF1Rank: number | null;
  count: number;
}> = [
  { fromRank: 0, toRank: 1, mode: 'seller_granted', requiredF1Rank: null, count: 0 },
  { fromRank: 1, toRank: 2, mode: 'f1_rank', requiredF1Rank: 1, count: 2 },
  { fromRank: 2, toRank: 3, mode: 'f1_rank', requiredF1Rank: 2, count: 2 },
  { fromRank: 3, toRank: 4, mode: 'f1_rank', requiredF1Rank: 3, count: 2 },
  { fromRank: 4, toRank: 5, mode: 'f1_rank', requiredF1Rank: 4, count: 2 },
  { fromRank: 5, toRank: 6, mode: 'f1_rank', requiredF1Rank: 5, count: 2 },
  { fromRank: 6, toRank: 7, mode: 'f1_rank', requiredF1Rank: 6, count: 2 },
  { fromRank: 7, toRank: 8, mode: 'f1_rank', requiredF1Rank: 7, count: 3 },
  { fromRank: 8, toRank: 9, mode: 'f1_rank', requiredF1Rank: 8, count: 3 },
  { fromRank: 9, toRank: 10, mode: 'f1_rank', requiredF1Rank: 9, count: 2 },
];

@Injectable()
export class MlmRankPromotionRuleRepository {
  constructor(
    @InjectRepository(MlmRankPromotionRule)
    private readonly orm: Repository<MlmRankPromotionRule>,
  ) {}

  /** Seed default rules if the table is empty. */
  async ensureSeeded(): Promise<void> {
    const count = await this.orm.count();
    if (count > 0) return;
    await this.orm.save(
      DEFAULT_RULES.map((r) =>
        this.orm.create({ ...r, isActive: true }),
      ),
    );
  }

  /** Get active rule for a given fromRank (null if no rule / at max rank). */
  async findByFromRank(fromRank: number): Promise<MlmRankPromotionRule | null> {
    return this.orm.findOne({
      where: { fromRank, isActive: true },
    });
  }

  /** All active rules ordered by fromRank ascending. */
  async listActive(): Promise<MlmRankPromotionRule[]> {
    return this.orm.find({
      where: { isActive: true },
      order: { fromRank: 'ASC' },
    });
  }

  /** All rules (including inactive) for admin view. */
  async listAll(): Promise<MlmRankPromotionRule[]> {
    return this.orm.find({ order: { fromRank: 'ASC' } });
  }

  async findById(id: number): Promise<MlmRankPromotionRule | null> {
    return this.orm.findOne({ where: { id } });
  }

  async create(data: {
    fromRank: number;
    toRank: number;
    mode: RankPromotionMode;
    requiredF1Rank?: number | null;
    count: number;
  }): Promise<MlmRankPromotionRule> {
    const rule = this.orm.create({
      fromRank: data.fromRank,
      toRank: data.toRank,
      mode: data.mode,
      requiredF1Rank: data.requiredF1Rank ?? null,
      count: data.count,
      isActive: true,
    });
    return this.orm.save(rule);
  }

  async update(
    id: number,
    data: Partial<{
      fromRank: number;
      toRank: number;
      mode: RankPromotionMode;
      requiredF1Rank: number | null;
      count: number;
      isActive: boolean;
    }>,
  ): Promise<MlmRankPromotionRule | null> {
    const rule = await this.findById(id);
    if (!rule) return null;
    Object.assign(rule, data);
    return this.orm.save(rule);
  }

  async remove(id: number): Promise<boolean> {
    const result = await this.orm.delete(id);
    return (result.affected ?? 0) > 0;
  }
}
