import { forwardRef, Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { NotificationType } from '../../common/constants/notification-type';
import { MlmRankInvalidException } from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { UsersService } from '../users/users.service';
import { WalletNotifyService } from '../wallet/wallet-notify.service';
import { MlmRankConfig } from './entities/mlm-rank-config.entity';
import type { MlmRankPromotionService } from './mlm-rank-promotion.service';

export const DEFAULT_RANK_CONFIGS: Array<{
  rank: number;
  name: string;
  teamPercent: string;
  referralPercent: string;
  globalFundTier: number | null;
}> = [
  {
    rank: 1,
    name: 'Nhà phân phối',
    teamPercent: '0.0000',
    referralPercent: '5.0000',
    globalFundTier: null,
  },
  {
    rank: 2,
    name: 'Nhà phân phối khu vực',
    teamPercent: '0.0000',
    referralPercent: '5.0000',
    globalFundTier: null,
  },
  {
    rank: 3,
    name: 'Đại lý',
    teamPercent: '2.0000',
    referralPercent: '7.0000',
    globalFundTier: null,
  },
  {
    rank: 4,
    name: 'Đại lý khu vực',
    teamPercent: '4.0000',
    referralPercent: '8.0000',
    globalFundTier: null,
  },
  {
    rank: 5,
    name: 'Giám đốc',
    teamPercent: '6.0000',
    referralPercent: '9.0000',
    globalFundTier: 5,
  },
  {
    rank: 6,
    name: 'Tổng tài',
    teamPercent: '8.0000',
    referralPercent: '10.0000',
    globalFundTier: 6,
  },
  {
    rank: 7,
    name: 'Hoàng quan',
    teamPercent: '10.0000',
    referralPercent: '10.0000',
    globalFundTier: 7,
  },
  {
    rank: 8,
    name: 'Hoàng quan 1 sao',
    teamPercent: '11.0000',
    referralPercent: '10.0000',
    globalFundTier: 7,
  },
  {
    rank: 9,
    name: 'Hoàng quan 2 sao',
    teamPercent: '12.0000',
    referralPercent: '10.0000',
    globalFundTier: 7,
  },
  {
    rank: 10,
    name: 'Hoàng quan 3 sao',
    teamPercent: '13.0000',
    referralPercent: '10.0000',
    globalFundTier: 10,
  },
];

@Injectable()
export class MlmRankConfigService {
  constructor(
    @InjectRepository(MlmRankConfig)
    private readonly ranks: Repository<MlmRankConfig>,
    private readonly users: UsersService,
    private readonly notify: WalletNotifyService,
    private readonly audit: AuditLogger,
    @Inject(forwardRef(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      return require('./mlm-rank-promotion.service').MlmRankPromotionService;
    }))
    private readonly promotion: MlmRankPromotionService,
  ) {}

  async ensureSeeded(): Promise<void> {
    const count = await this.ranks.count();
    if (count === 0) {
      await this.ranks.save(
        DEFAULT_RANK_CONFIGS.map((r) =>
          this.ranks.create({
            rank: r.rank,
            name: r.name,
            teamPercent: r.teamPercent,
            referralPercent: r.referralPercent,
            globalFundTier: r.globalFundTier,
            isActive: true,
          }),
        ),
      );
      return;
    }
    // Keep display names in sync with product ladder (idempotent).
    for (const cfg of DEFAULT_RANK_CONFIGS) {
      await this.ranks.update(
        { rank: cfg.rank },
        { name: cfg.name },
      );
    }
  }

  async list(): Promise<MlmRankConfig[]> {
    await this.ensureSeeded();
    return this.ranks.find({ order: { rank: 'ASC' } });
  }

  async updateRankConfig(
    actor: AuthUser,
    rank: number,
    input: {
      name?: string;
      teamPercent?: number;
      referralPercent?: number;
      globalFundTier?: number | null;
      isActive?: boolean;
    },
  ) {
    await this.ensureSeeded();
    const cfg = await this.ranks.findOne({ where: { rank } });
    if (!cfg) throw new MlmRankInvalidException();

    if (input.name !== undefined) cfg.name = input.name;
    if (input.teamPercent !== undefined) {
      cfg.teamPercent = Number(input.teamPercent).toFixed(4);
    }
    if (input.referralPercent !== undefined) {
      cfg.referralPercent = Number(input.referralPercent).toFixed(4);
    }
    if (input.globalFundTier !== undefined) {
      cfg.globalFundTier = input.globalFundTier;
    }
    if (input.isActive !== undefined) {
      cfg.isActive = input.isActive;
    }

    const saved = await this.ranks.save(cfg);

    this.audit.info({
      action: 'admin.mlm.rank_config.update',
      outcome: 'success',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'mlm_rank_config',
      resourceId: String(rank),
      meta: {
        name: saved.name,
        teamPercent: saved.teamPercent,
        referralPercent: saved.referralPercent,
        globalFundTier: saved.globalFundTier,
        isActive: saved.isActive,
      },
    });

    return saved;
  }

  /**
   * Load team percent as fraction (0–1) for a given rank from DB.
   * Falls back to 0 if not found.
   */
  async getTeamPercent(rank: number): Promise<number> {
    const cfg = await this.ranks.findOne({ where: { rank } });
    return cfg ? Number(cfg.teamPercent) / 100 : 0;
  }

  /**
   * Load referral percent as fraction (0–1) for a given rank from DB.
   * Falls back to 0 if not found.
   */
  async getReferralPercent(rank: number): Promise<number> {
    const cfg = await this.ranks.findOne({ where: { rank } });
    return cfg ? Number(cfg.referralPercent) / 100 : 0;
  }

  /**
   * Load all rank configs as a lookup map (rank → { teamPercent, referralPercent }).
   * Used by commission engines.
   */
  async getRateTable(): Promise<Map<number, { team: number; referral: number }>> {
    await this.ensureSeeded();
    const configs = await this.ranks.find();
    const map = new Map<number, { team: number; referral: number }>();
    for (const cfg of configs) {
      map.set(cfg.rank, {
        team: Number(cfg.teamPercent) / 100,
        referral: Number(cfg.referralPercent) / 100,
      });
    }
    return map;
  }

  /**
   * Get the highest active rank number from DB.
   * Used by reconcile job to skip users already at max rank.
   */
  async getMaxRank(): Promise<number> {
    await this.ensureSeeded();
    const configs = await this.ranks.find({
      where: { isActive: true },
      order: { rank: 'DESC' },
      take: 1,
    });
    return configs[0]?.rank ?? 10;
  }

  /**
   * Get distinct global fund tiers from active rank configs.
   * Replaces the hardcoded [5, 6, 7, 10] array.
   */
  async getGlobalFundTiers(): Promise<number[]> {
    await this.ensureSeeded();
    const configs = await this.ranks.find({
      where: { isActive: true },
      order: { globalFundTier: 'ASC' },
    });
    const tiers = [
      ...new Set(
        configs
          .filter((c) => c.globalFundTier != null)
          .map((c) => c.globalFundTier!),
      ),
    ];
    return tiers.sort((a, b) => a - b);
  }

  /**
   * Create a new rank config entry (for adding ranks beyond the default 10).
   */
  async createRankConfig(
    actor: AuthUser,
    input: {
      rank: number;
      name: string;
      teamPercent: number;
      referralPercent: number;
      globalFundTier?: number | null;
    },
  ) {
    await this.ensureSeeded();
    const existing = await this.ranks.findOne({ where: { rank: input.rank } });
    if (existing) {
      throw new MlmRankInvalidException();
    }
    const cfg = this.ranks.create({
      rank: input.rank,
      name: input.name,
      teamPercent: Number(input.teamPercent).toFixed(4),
      referralPercent: Number(input.referralPercent).toFixed(4),
      globalFundTier: input.globalFundTier ?? null,
      isActive: true,
    });
    const saved = await this.ranks.save(cfg);

    this.audit.info({
      action: 'admin.mlm.rank_config.create',
      outcome: 'success',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'mlm_rank_config',
      resourceId: String(saved.rank),
      meta: {
        name: saved.name,
        teamPercent: saved.teamPercent,
        referralPercent: saved.referralPercent,
        globalFundTier: saved.globalFundTier,
      },
    });

    return saved;
  }

  async setUserRank(userId: string, rank: number, actor?: AuthUser) {
    if (!Number.isInteger(rank) || rank < 0) {
      throw new MlmRankInvalidException();
    }
    if (rank === 0) {
      const user = await this.users.updateMlmRank(userId, 0);
      this.audit.info({
        action: 'admin.mlm.rank.set',
        outcome: 'success',
        actorId: actor?.id,
        actorEmail: actor?.email,
        resourceType: 'user',
        resourceId: user.id,
        meta: { mlmRank: 0, rankName: 'Seller' },
      });
      await this.notify.toUser(
        user.id,
        'MLM rank updated',
        'Your MLM rank is now Seller (rank 0).',
        NotificationType.MLM_RANK_UPDATED,
        { mlmRank: '0' },
      );
      await this.promotion.onRankChanged(user.id);
      return {
        userId: user.id,
        email: user.email,
        fullName: user.fullName,
        mlmRank: 0,
        rankName: 'Seller',
      };
    }
    await this.ensureSeeded();
    const cfg = await this.ranks.findOne({ where: { rank } });
    if (!cfg?.isActive) throw new MlmRankInvalidException();
    const user = await this.users.updateMlmRank(userId, rank);

    this.audit.info({
      action: 'admin.mlm.rank.set',
      outcome: 'success',
      actorId: actor?.id,
      actorEmail: actor?.email,
      resourceType: 'user',
      resourceId: user.id,
      meta: { mlmRank: user.mlmRank, rankName: cfg.name },
    });
    await this.notify.toUser(
      user.id,
      'MLM rank updated',
      `Your MLM rank is now ${cfg.name} (rank ${user.mlmRank}).`,
      NotificationType.MLM_RANK_UPDATED,
      { mlmRank: String(user.mlmRank) },
    );

    await this.promotion.onRankChanged(user.id);

    return {
      userId: user.id,
      email: user.email,
      fullName: user.fullName,
      mlmRank: user.mlmRank,
      rankName: cfg.name,
    };
  }
}
