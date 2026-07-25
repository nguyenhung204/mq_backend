import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { MlmRankInvalidException } from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { UsersService } from '../users/users.service';
import { WalletNotifyService } from '../wallet/wallet-notify.service';
import { MlmRankConfig } from './entities/mlm-rank-config.entity';

export const DEFAULT_RANK_CONFIGS: Array<{
  rank: number;
  name: string;
  teamPercent: string;
  referralPercent: string;
  globalFundTier: number | null;
}> = [
  { rank: 1, name: 'Phân phối', teamPercent: '0.0000', referralPercent: '5.0000', globalFundTier: null },
  { rank: 2, name: 'Rank 2', teamPercent: '0.0000', referralPercent: '5.0000', globalFundTier: null },
  { rank: 3, name: 'Đại lý', teamPercent: '2.0000', referralPercent: '7.0000', globalFundTier: null },
  { rank: 4, name: 'Rank 4', teamPercent: '4.0000', referralPercent: '8.0000', globalFundTier: null },
  { rank: 5, name: 'Giám đốc', teamPercent: '6.0000', referralPercent: '9.0000', globalFundTier: 5 },
  { rank: 6, name: 'Chủ tịch', teamPercent: '8.0000', referralPercent: '10.0000', globalFundTier: 6 },
  { rank: 7, name: 'Crown', teamPercent: '10.0000', referralPercent: '10.0000', globalFundTier: 7 },
  { rank: 8, name: 'Crown 1★', teamPercent: '11.0000', referralPercent: '10.0000', globalFundTier: 7 },
  { rank: 9, name: 'Crown 2★', teamPercent: '12.0000', referralPercent: '10.0000', globalFundTier: 7 },
  { rank: 10, name: 'Crown 3★', teamPercent: '13.0000', referralPercent: '10.0000', globalFundTier: 10 },
];

@Injectable()
export class MlmRankConfigService {
  constructor(
    @InjectRepository(MlmRankConfig)
    private readonly ranks: Repository<MlmRankConfig>,
    private readonly users: UsersService,
    private readonly notify: WalletNotifyService,
    private readonly audit: AuditLogger,
  ) {}

  async ensureSeeded(): Promise<void> {
    const count = await this.ranks.count();
    if (count > 0) return;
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
  }

  async list(): Promise<MlmRankConfig[]> {
    await this.ensureSeeded();
    return this.ranks.find({ order: { rank: 'ASC' } });
  }

  async setUserRank(userId: string, rank: number, actor?: AuthUser) {
    if (!Number.isInteger(rank) || rank < 1 || rank > 10) {
      throw new MlmRankInvalidException();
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
    );

    return {
      userId: user.id,
      email: user.email,
      fullName: user.fullName,
      mlmRank: user.mlmRank,
      rankName: cfg.name,
    };
  }
}
