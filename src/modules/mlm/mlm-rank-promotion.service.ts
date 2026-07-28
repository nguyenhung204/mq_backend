import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThanOrEqual, Repository } from 'typeorm';
import { NotificationType } from '../../common/constants/notification-type';
import {
  getRankQualifyOrderStatus,
  promotionRuleForRank,
  RANK_PROMOTION_RULES,
} from '../../common/constants/mlm-rank-promotion.constants';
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

const RANK_DISPLAY_NAMES: Record<number, string> = {
  0: 'Seller',
  1: 'Nhà phân phối',
  2: 'Nhà phân phối khu vực',
  3: 'Đại lý',
  4: 'Đại lý khu vực',
  5: 'Giám đốc',
  6: 'Tổng tài',
  7: 'Hoàng quan',
  8: 'Hoàng quan 1 sao',
  9: 'Hoàng quan 2 sao',
  10: 'Hoàng quan 3 sao',
};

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
  ) {}

  rankName(rank: number): string {
    return RANK_DISPLAY_NAMES[rank] ?? `Rank ${rank}`;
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

    const rule = promotionRuleForRank(sponsor.mlmRank);
    if (!rule) return false;

    // Seller → NPP only applies to users who opened a shop (SELLER).
    if (
      rule.mode === 'qualify_orders' &&
      !sponsor.roles?.includes(UserRole.SELLER)
    ) {
      return false;
    }

    const currentCount =
      rule.mode === 'qualify_orders'
        ? await this.countF1WithQualifyOrder(sponsorId)
        : await this.countF1WithRank(sponsorId, rule.requiredF1Rank!);

    if (currentCount < rule.count) return false;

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
      `Your MLM rank is now ${this.rankName(rule.toRank)} (rank ${rule.toRank}).`,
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

  async getProgress(userId: string) {
    const user = await this.users.findByIdOrFail(userId);
    const rule = promotionRuleForRank(user.mlmRank);
    const qualifyOrderStatus = getRankQualifyOrderStatus();

    if (!rule) {
      return {
        mlmRank: user.mlmRank,
        rankName: this.rankName(user.mlmRank),
        nextRank: null,
        nextRankName: null,
        mode: null,
        requiredCount: null,
        currentCount: null,
        requiredF1Rank: null,
        qualifyOrderStatus,
        rules: RANK_PROMOTION_RULES,
      };
    }

    const currentCount =
      rule.mode === 'qualify_orders'
        ? await this.countF1WithQualifyOrder(userId)
        : await this.countF1WithRank(userId, rule.requiredF1Rank!);

    return {
      mlmRank: user.mlmRank,
      rankName: this.rankName(user.mlmRank),
      nextRank: rule.toRank,
      nextRankName: this.rankName(rule.toRank),
      mode: rule.mode,
      requiredCount: rule.count,
      currentCount,
      requiredF1Rank: rule.requiredF1Rank ?? null,
      qualifyOrderStatus,
      eligibleAsSeller:
        rule.mode !== 'qualify_orders' ||
        Boolean(user.roles?.includes(UserRole.SELLER)),
    };
  }
}
