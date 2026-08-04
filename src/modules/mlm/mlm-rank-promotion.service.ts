import { forwardRef, Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThanOrEqual, Repository } from 'typeorm';
import { NotificationType } from '../../common/constants/notification-type';
import { getRankQualifyOrderStatus } from '../../common/constants/mlm-rank-promotion.constants';
import {
  ORDER_RANK_QUALIFY_EVENT,
  OrderRankQualifyPayload,
} from '../../common/constants/order-events';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { Order } from '../orders/entities/order.entity';
import { User } from '../users/entities/user.entity';
import { UsersService } from '../users/users.service';
import { WalletNotifyService } from '../wallet/wallet-notify.service';
import type { MlmRankConfigService } from './mlm-rank-config.service';
import { MlmRankPromotionRuleRepository } from './mlm-rank-promotion-rule.repository';

@Injectable()
export class MlmRankPromotionService {
  constructor(
    @InjectRepository(User)
    private readonly usersRepo: Repository<User>,
    @InjectRepository(Order)
    private readonly orders: Repository<Order>,
    private readonly users: UsersService,
    private readonly notify: WalletNotifyService,
    private readonly audit: AuditLogger,
    private readonly ruleRepo: MlmRankPromotionRuleRepository,
    @Inject(forwardRef(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      return require('./mlm-rank-config.service').MlmRankConfigService;
    }))
    private readonly rankConfig: MlmRankConfigService,
  ) {}

  async rankName(rank: number): Promise<string> {
    if (rank === 0) return 'Seller';
    const configs = await this.rankConfig.list();
    const cfg = configs.find((c) => c.rank === rank);
    return cfg?.name ?? `Rank ${rank}`;
  }

  async countF1WithRank(
    sponsorId: string,
    requiredF1Rank: number,
  ): Promise<number> {
    return this.usersRepo.count({
      where: {
        referrerId: sponsorId,
        mlmRank: MoreThanOrEqual(requiredF1Rank),
        status: UserStatus.ACTIVE,
      },
    });
  }

  /** Distinct direct F1 who have ≥1 order at qualify status. */
  async countF1WithQualifyOrder(sponsorId: string): Promise<number> {
    const status = getRankQualifyOrderStatus();
    const raw = await this.orders
      .createQueryBuilder('o')
      .innerJoin(User, 'u', 'u.id = o.buyer_id')
      .where('u.referrer_id = :sponsorId', { sponsorId })
      .andWhere('u.status = :userStatus', { userStatus: UserStatus.ACTIVE })
      .andWhere('o.status = :status', { status })
      .select('COUNT(DISTINCT o.buyer_id)', 'cnt')
      .getRawOne<{ cnt: string }>();
    return Number(raw?.cnt ?? 0);
  }

  /**
   * Evaluate one promotion step for sponsor. Returns true if rank increased.
   */
  async tryPromote(sponsorId: string): Promise<boolean> {
    const sponsor = await this.users.findById(sponsorId);
    if (!sponsor || sponsor.status !== UserStatus.ACTIVE) return false;

    await this.ruleRepo.ensureSeeded();
    const rule = await this.ruleRepo.findByFromRank(sponsor.mlmRank);
    if (!rule) return false;

    // seller_granted: user just needs SELLER role (approved shop)
    let currentCount = 0;
    if (rule.mode === 'seller_granted') {
      if (!sponsor.roles?.includes(UserRole.SELLER)) {
        return false;
      }
      currentCount = 1;
    } else if (rule.mode === 'qualify_orders') {
      if (!sponsor.roles?.includes(UserRole.SELLER)) {
        return false;
      }
      currentCount = await this.countF1WithQualifyOrder(sponsorId);
      if (currentCount < rule.count) return false;
    } else {
      // f1_rank mode
      currentCount = await this.countF1WithRank(sponsorId, rule.requiredF1Rank!);
      if (currentCount < rule.count) return false;
    }

    const fromRank = sponsor.mlmRank;
    await this.users.updateMlmRank(sponsorId, rule.toRank);

    this.audit.info({
      action: 'mlm.rank.auto_promote',
      outcome: 'success',
      resourceType: 'user',
      resourceId: sponsorId,
      meta: {
        fromRank,
        toRank: rule.toRank,
        mode: rule.mode,
        currentCount,
        requiredCount: rule.count,
        requiredF1Rank: rule.requiredF1Rank ?? null,
      },
    });
    await this.notify.toUser(
      sponsorId,
      'MLM rank upgraded',
      `Your MLM rank is now ${await this.rankName(rule.toRank)} (rank ${rule.toRank}).`,
      NotificationType.MLM_RANK_UPGRADED,
      { mlmRank: String(rule.toRank), previousRank: String(fromRank) },
    );

    return true;
  }

  /**
   * After user `changedUserId` changes rank (or qualifies via order),
   * walk up the sponsor chain and promote while rules are satisfied.
   */
  async onRankChanged(changedUserId: string): Promise<void> {
    const user = await this.users.findById(changedUserId);
    if (!user?.referrerId) return;

    let sponsorId: string | null = user.referrerId;
    const seen = new Set<string>();
    while (sponsorId && !seen.has(sponsorId)) {
      seen.add(sponsorId);
      const promoted = await this.tryPromote(sponsorId);
      if (!promoted) break;
      const sponsor = await this.users.findById(sponsorId);
      sponsorId = sponsor?.referrerId ?? null;
    }
  }

  async onQualifyOrder(buyerId: string): Promise<void> {
    await this.onRankChanged(buyerId);
  }

  @OnEvent(ORDER_RANK_QUALIFY_EVENT)
  async handleQualifyOrder(payload: OrderRankQualifyPayload): Promise<void> {
    try {
      await this.onQualifyOrder(payload.buyerId);
    } catch (err) {
      this.audit.error({
        action: 'mlm.rank.qualify_order',
        outcome: 'failure',
        resourceType: 'order',
        resourceId: payload.orderId,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  @OnEvent('shop.approved.rank_check')
  async handleShopApproved(payload: { ownerId: string }): Promise<void> {
    try {
      await this.tryPromote(payload.ownerId);
    } catch {
      // Non-critical — reconcile job will catch up
    }
  }

  async getProgress(userId: string) {
    const user = await this.users.findByIdOrFail(userId);
    await this.ruleRepo.ensureSeeded();
    const rule = await this.ruleRepo.findByFromRank(user.mlmRank);
    const allRules = await this.ruleRepo.listActive();
    const qualifyOrderStatus = getRankQualifyOrderStatus();

    if (!rule) {
      return {
        mlmRank: user.mlmRank,
        rankName: await this.rankName(user.mlmRank),
        nextRank: null,
        nextRankName: null,
        mode: null,
        requiredCount: null,
        currentCount: null,
        requiredF1Rank: null,
        qualifyOrderStatus,
        rules: allRules.map((r) => ({
          fromRank: r.fromRank,
          toRank: r.toRank,
          mode: r.mode,
          requiredF1Rank: r.requiredF1Rank,
          count: r.count,
        })),
      };
    }

    let currentCount: number;
    if (rule.mode === 'seller_granted') {
      currentCount = user.roles?.includes(UserRole.SELLER) ? 1 : 0;
    } else if (rule.mode === 'qualify_orders') {
      currentCount = await this.countF1WithQualifyOrder(userId);
    } else {
      currentCount = await this.countF1WithRank(userId, rule.requiredF1Rank!);
    }

    return {
      mlmRank: user.mlmRank,
      rankName: await this.rankName(user.mlmRank),
      nextRank: rule.toRank,
      nextRankName: await this.rankName(rule.toRank),
      mode: rule.mode,
      requiredCount: rule.mode === 'seller_granted' ? 1 : rule.count,
      currentCount,
      requiredF1Rank: rule.requiredF1Rank ?? null,
      qualifyOrderStatus,
      eligibleAsSeller:
        rule.mode === 'seller_granted'
          ? Boolean(user.roles?.includes(UserRole.SELLER))
          : rule.mode !== 'qualify_orders' ||
            Boolean(user.roles?.includes(UserRole.SELLER)),
    };
  }
}
