import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { NotificationType } from '../../common/constants/notification-type';
import { OrderStatus } from '../../common/constants/order-status';
import { PayoutRequestStatus } from '../../common/constants/wallet.constants';
import { RmaStatus } from '../../common/constants/rma-status';
import { ReviewStatus } from '../../common/constants/review-status';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import {
  DsarAlreadyOpenException,
  DsarInvalidStatusException,
  DsarNotFoundException,
  DsarTargetForbiddenException,
  ForbiddenActionException,
  SellerAccountClosureBlockedException,
  SubAccountHasChildrenException,
  UserNotFoundException,
} from '../../common/errors/domain.exceptions';
import { releaseSubAccountSlot, revokePendingInvites } from './sub-account-counter';
import { getSkipTake, PaginatedResult } from '../../common/pagination';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { NotificationCenter } from '../notifications/notification-center.service';
import { Order } from '../orders/entities/order.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { Product } from '../products/entities/product.entity';
import { ProductReviewReply } from '../reviews/entities/product-review-reply.entity';
import { ProductReview } from '../reviews/entities/product-review.entity';
import { Shop } from '../shops/entities/shop.entity';
import { TokenService } from '../auth/token.service';
import { assertWalletSettled } from '../wallet/wallet-closure';
import { Wallet } from '../wallet/entities/wallet.entity';
import { PayoutRequest } from '../wallet/entities/payout-request.entity';
import { User } from './entities/user.entity';
import {
  DsarRequest,
  DsarRequestSource,
  DsarRequestStatus,
} from './entities/dsar-request.entity';

/** Non-terminal order statuses — seller still has obligations to fulfil. */
const ACTIVE_ORDER_STATUSES: OrderStatus[] = [
  OrderStatus.PENDING,
  OrderStatus.PAID,
  OrderStatus.CONFIRMED,
  OrderStatus.PACKED,
  OrderStatus.SHIPPED,
];

/** Non-terminal payout request statuses. */
const PENDING_PAYOUT_STATUSES: PayoutRequestStatus[] = [
  PayoutRequestStatus.PENDING,
  PayoutRequestStatus.APPROVED,
  PayoutRequestStatus.PROCESSING,
  PayoutRequestStatus.PAID_UNRECONCILED,
];

@Injectable()
export class DsarService {
  constructor(
    @InjectRepository(DsarRequest)
    private readonly dsarRequests: Repository<DsarRequest>,
    @InjectRepository(User)
    private readonly users: Repository<User>,
    @InjectRepository(Order)
    private readonly orders: Repository<Order>,
    @InjectRepository(RmaRequest)
    private readonly rmaRequests: Repository<RmaRequest>,
    @InjectRepository(Shop)
    private readonly shops: Repository<Shop>,
    @InjectRepository(Wallet)
    private readonly wallets: Repository<Wallet>,
    @InjectRepository(PayoutRequest)
    private readonly payoutRequests: Repository<PayoutRequest>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly tokenService: TokenService,
    private readonly notificationCenter: NotificationCenter,
    private readonly audit: AuditLogger,
  ) {}

  async createBuyerRequest(actorId: string, note?: string): Promise<DsarRequest> {
    const actor = await this.users.findOneBy({ id: actorId });
    if (
      !actor ||
      actor.status !== UserStatus.ACTIVE ||
      !actor.roles.includes(UserRole.BUYER) ||
      actor.roles.includes(UserRole.SELLER)
    ) {
      throw new ForbiddenActionException(
        'Only active buyer accounts can create data deletion requests',
      );
    }

    await assertWalletSettled(this.dataSource.manager, actorId);

    const request = await this.createRequest(
      actorId,
      actorId,
      DsarRequestSource.BUYER_SELF,
      note,
    );
    await this.notifyAdmins(request);
    return request;
  }

  /**
   * Seller-initiated account closure request.
   * Runs 4 pre-flight checks in parallel; throws SellerAccountClosureBlockedException
   * with full detail if any condition is not met.
   *
   * Checks:
   *  1. No active shop orders (PENDING → SHIPPED)
   *  2. No open RMA requests (PENDING or APPROVED)
   *  3. No pending payout requests (PENDING or APPROVED)
   *  4. Wallet balance is zero (available and frozen; a negative balance blocks too)
   */
  async createSellerRequest(actorId: string, note?: string): Promise<DsarRequest> {
    const actor = await this.users.findOneBy({ id: actorId });
    if (
      !actor ||
      actor.status !== UserStatus.ACTIVE ||
      !actor.roles.includes(UserRole.SELLER)
    ) {
      throw new ForbiddenActionException(
        'Only active seller accounts can use this endpoint',
      );
    }

    // Seller owns a shop via shops.owner_id, not via users.shop_id
    // (users.shop_id is for staff members assigned to a shop)
    const shop = await this.shops.findOne({ where: { ownerId: actorId } });

    const [activeOrders, openRmas, pendingPayouts, wallet] = await Promise.all([
      // 1. Active orders on seller's shop
      shop
        ? this.orders.count({
            where: {
              shopId: shop.id,
              status: In(ACTIVE_ORDER_STATUSES),
            },
          })
        : Promise.resolve(0),

      // 2. Open RMA requests on seller's shop
      shop
        ? this.rmaRequests.count({
            where: {
              shopId: shop.id,
              status: In([
                RmaStatus.PENDING,
                RmaStatus.REQUESTED,
                RmaStatus.APPROVED,
                RmaStatus.RETURN_SHIPPED,
                RmaStatus.RETURN_RECEIVED,
                RmaStatus.RETURN_REJECTED,
                RmaStatus.DISPUTED,
                RmaStatus.REFUND_PENDING,
                RmaStatus.REFUND_SENT,
                RmaStatus.GOODS_RETURN_PENDING,
                RmaStatus.GOODS_RETURN_SHIPPED,
              ]),
            },
          })
        : Promise.resolve(0),

      // 3. Pending wallet payout requests belonging to the seller
      this.payoutRequests.count({
        where: {
          userId: actorId,
          status: In(PENDING_PAYOUT_STATUSES),
        },
      }),

      // 4. Wallet balance
      this.wallets.findOne({ where: { userId: actorId } }),
    ]);

    const availableBalance = Number(wallet?.availableBalance ?? 0);
    const frozenBalance = Number(wallet?.frozenBalance ?? 0);
    const totalBalance = availableBalance + frozenBalance;

    if (activeOrders > 0 || openRmas > 0 || pendingPayouts > 0 || availableBalance !== 0 || frozenBalance !== 0) {
      throw new SellerAccountClosureBlockedException({
        activeOrders,
        openRmas,
        pendingPayouts,
        walletBalance: totalBalance.toFixed(2),
      });
    }

    const request = await this.createRequest(
      actorId,
      actorId,
      DsarRequestSource.BUYER_SELF,
      note,
    );
    await this.notifyAdmins(request);
    return request;
  }

  async createAdminRequest(
    actorId: string,
    targetUserId: string,
    note?: string,
  ): Promise<DsarRequest> {
    await this.assertTargetExists(targetUserId);
    return this.createRequest(
      actorId,
      targetUserId,
      DsarRequestSource.ADMIN_PROXY,
      note,
    );
  }

  async listForUser(userId: string): Promise<DsarRequest[]> {
    return this.dsarRequests.find({
      where: { targetUserId: userId },
      order: { createdAt: 'DESC' },
    });
  }

  async list(
    filter: {
      page: number;
      pageSize: number;
      status?: DsarRequestStatus;
      targetUserId?: string;
    },
  ): Promise<PaginatedResult<DsarRequest>> {
    const where = {
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.targetUserId ? { targetUserId: filter.targetUserId } : {}),
    };
    const { skip, take } = getSkipTake(filter);
    const [items, total] = await this.dsarRequests.findAndCount({
      where,
      order: { createdAt: 'DESC' },
      skip,
      take,
    });
    return { items, total, page: filter.page, pageSize: filter.pageSize };
  }

  async approve(actorId: string, id: string): Promise<DsarRequest> {
    const request = await this.findOrFail(id);
    if (request.status !== DsarRequestStatus.SUBMITTED) {
      throw new DsarInvalidStatusException(
        'Only submitted data deletion requests can be approved',
      );
    }
    request.status = DsarRequestStatus.APPROVED;
    request.approvedBy = actorId;
    const saved = await this.dsarRequests.save(request);
    this.audit.info({
      action: 'admin.dsar.approve',
      actorId,
      resourceType: 'dsar_request',
      resourceId: saved.id,
      before: { status: DsarRequestStatus.SUBMITTED },
      after: { status: saved.status, approvedBy: actorId },
    });
    return saved;
  }

  async reject(actorId: string, id: string): Promise<DsarRequest> {
    const request = await this.findOrFail(id);
    if (
      request.status !== DsarRequestStatus.SUBMITTED &&
      request.status !== DsarRequestStatus.APPROVED
    ) {
      throw new DsarInvalidStatusException(
        'Only open data deletion requests can be rejected',
      );
    }
    const previousStatus = request.status;
    request.status = DsarRequestStatus.REJECTED;
    const saved = await this.dsarRequests.save(request);
    this.audit.info({
      action: 'admin.dsar.reject',
      actorId,
      resourceType: 'dsar_request',
      resourceId: saved.id,
      before: { status: previousStatus },
      after: { status: saved.status },
    });
    return saved;
  }

  async execute(actorId: string, id: string): Promise<DsarRequest> {
    const { request, parentAccountId, before, after } = await this.dataSource.transaction(
      async (manager) => {
        const request = await manager
          .getRepository(DsarRequest)
          .createQueryBuilder('dsar')
          .setLock('pessimistic_write')
          .where('dsar.id = :id', { id })
          .getOne();
        if (!request) {
          throw new DsarNotFoundException();
        }
        if (request.status !== DsarRequestStatus.APPROVED) {
          throw new DsarInvalidStatusException(
            'Only approved data deletion requests can be executed',
          );
        }

        const user = await manager
          .getRepository(User)
          .createQueryBuilder('user')
          .setLock('pessimistic_write')
          .where('user.id = :id', { id: request.targetUserId })
          .getOne();
        if (!user || user.status === UserStatus.DELETED) {
          throw new UserNotFoundException();
        }
        if (user.roles.includes(UserRole.SUPER_ADMIN)) {
          throw new DsarTargetForbiddenException();
        }
        // C4 (D-C4-4): an account that still owns live sub-accounts cannot be erased; the row is locked, so the count is exact
        if (user.subAccountCount > 0) {
          throw new SubAccountHasChildrenException({
            subAccountCount: user.subAccountCount,
          });
        }

        // MQ-13: points may have arrived since the request was made
        await assertWalletSettled(manager, user.id);

        const before = {
          fullName: user.fullName,
          email: user.email,
          avatarUrl: user.avatarUrl,
          status: user.status,
        };
        user.fullName = 'Deleted User';
        user.email = `deleted_${user.id.replaceAll('-', '')}@hidden.local`;
        user.avatarUrl = null;
        user.status = UserStatus.DELETED;
        await manager.getRepository(User).save(user);
        // C4: an erased sub-account gives its slot back to the owner, in this same transaction
        if (user.parentAccountId) {
          await releaseSubAccountSlot(manager, user.parentAccountId);
        }
        await revokePendingInvites(manager, user.id);

        const reviewRepo = manager.getRepository(ProductReview);
        const reviews = await reviewRepo.find({
          where: { buyerId: user.id },
          select: ['id', 'productId', 'status'],
        });
        const productIds = new Set<string>();
        for (const review of reviews) {
          if (review.status !== ReviewStatus.DELETED) {
            review.status = ReviewStatus.DELETED;
            await reviewRepo.save(review);
            productIds.add(review.productId);
          }
        }
        await manager.getRepository(ProductReviewReply).delete({
          sellerId: user.id,
        });
        for (const productId of productIds) {
          const raw = await reviewRepo
            .createQueryBuilder('r')
            .select('COALESCE(AVG(r.rating), 0)', 'avg')
            .addSelect('COUNT(*)', 'count')
            .where('r.product_id = :productId', { productId })
            .andWhere('r.status = :status', { status: ReviewStatus.VISIBLE })
            .getRawOne<{ avg: string; count: string }>();
          await manager.getRepository(Product).update(
            { id: productId },
            {
              ratingAvg: Number(raw?.avg ?? 0).toFixed(2),
              reviewCount: Number(raw?.count ?? 0),
            },
          );
        }

        request.status = DsarRequestStatus.EXECUTED;
        request.executedBy = actorId;
        const saved = await manager.getRepository(DsarRequest).save(request);
        return {
          request: saved,
          parentAccountId: user.parentAccountId,
          before,
          after: {
            fullName: user.fullName,
            email: user.email,
            avatarUrl: user.avatarUrl,
            status: user.status,
          },
        };
      },
    );

    await this.tokenService.revokeAllUserRefreshTokens(request.targetUserId);
    this.audit.info({
      action: 'admin.dsar.execute',
      actorId,
      resourceType: 'dsar_request',
      resourceId: request.id,
      before,
      after,
      meta: {
        targetUserId: request.targetUserId,
        // C4: an erased sub-account gives its slot back to the owner (same transaction as the erasure)
        ...(parentAccountId ? { parentAccountId, subAccountSlotReleased: true } : {}),
      },
    });
    return request;
  }

  private async createRequest(
    actorId: string,
    targetUserId: string,
    source: DsarRequestSource,
    note?: string,
  ): Promise<DsarRequest> {
    const open = await this.dsarRequests.exists({
      where: {
        targetUserId,
        status: In([DsarRequestStatus.SUBMITTED, DsarRequestStatus.APPROVED]),
      },
    });
    if (open) {
      throw new DsarAlreadyOpenException();
    }

    const request = this.dsarRequests.create({
      targetUserId,
      createdBy: actorId,
      source,
      status: DsarRequestStatus.SUBMITTED,
      note: note?.trim() || null,
      approvedBy: null,
      executedBy: null,
    });
    const saved = await this.dsarRequests.save(request);
    this.audit.info({
      action: 'admin.dsar.create',
      actorId,
      resourceType: 'dsar_request',
      resourceId: saved.id,
      after: {
        targetUserId: saved.targetUserId,
        source: saved.source,
        status: saved.status,
      },
    });
    return saved;
  }

  private async assertTargetExists(userId: string): Promise<void> {
    const user = await this.users.findOneBy({ id: userId });
    if (!user || user.status === UserStatus.DELETED) {
      throw new UserNotFoundException();
    }
  }

  private async findOrFail(id: string): Promise<DsarRequest> {
    const request = await this.dsarRequests.findOneBy({ id });
    if (!request) {
      throw new DsarNotFoundException();
    }
    return request;
  }

  private async notifyAdmins(request: DsarRequest): Promise<void> {
    await this.notificationCenter.dispatch({
      type: NotificationType.DSAR_REQUEST_NEW,
      meta: { dsarRequestId: request.id },
      context: {
        title: 'New data deletion request',
        body: `DSAR request ${request.id} is awaiting review`,
      },
    });
  }
}
