import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { NotificationType } from '../../common/constants/notification-type';
import { OrderStatus } from '../../common/constants/order-status';
import { Permission } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { PayoutRequestStatus } from '../../common/constants/wallet.constants';
import { RmaStatus } from '../../common/constants/rma-status';
import {
  ForbiddenActionException,
  SellerAccountClosureBlockedException,
} from '../../common/errors/domain.exceptions';
import { toPaginatedData } from '../../common/pagination';
import { RbacService } from '../../common/rbac/rbac.service';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MailService } from '../../infra/mail/mail.service';
import { TokenService } from '../auth/token.service';
import { NotificationCenter } from '../notifications/notification-center.service';
import { Order } from '../orders/entities/order.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { Shop } from '../shops/entities/shop.entity';
import { Wallet } from '../wallet/entities/wallet.entity';
import { PayoutRequest } from '../wallet/entities/payout-request.entity';
import { UsersService } from './users.service';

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
export class AdminUsersService {
  constructor(
    private readonly usersService: UsersService,
    private readonly tokenService: TokenService,
    private readonly mailService: MailService,
    private readonly notificationCenter: NotificationCenter,
    private readonly events: EventEmitter2,
    private readonly audit: AuditLogger,
    private readonly rbac: RbacService,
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
  ) {}

  async listUsers(input: {
    actorRoles: UserRole[];
    status?: UserStatus.ACTIVE | UserStatus.LOCKED | UserStatus.PENDING_ACTIVATION;
    q?: string;
    includeStaff?: boolean;
    page: number;
    pageSize: number;
  }) {
    this.assertCan(input.actorRoles, Permission.VIEW_USERS);

    const result = await this.usersService.listCustomers({
      status: input.status,
      q: input.q,
      includeStaff: input.includeStaff,
      page: input.page,
      pageSize: input.pageSize,
    });

    // MQ-04: admins see the member's wallet, negative balances included
    const wallets = result.items.length
      ? await this.wallets.find({ where: { userId: In(result.items.map((u) => u.id)) } })
      : [];
    const balanceOf = new Map(wallets.map((w) => [w.userId, w.availableBalance]));

    return {
      message: 'Users retrieved successfully',
      data: toPaginatedData(
        result.items.map((user) => ({
          ...this.usersService.toProfile(user),
          walletAvailableBalance: balanceOf.get(user.id) ?? '0.00',
        })),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async lockUser(actorId: string, actorRoles: UserRole[], userId: string) {
    this.assertCan(actorRoles, Permission.DELETE_ACCOUNT);
    if (userId === actorId) {
      throw new ForbiddenActionException();
    }
    const user = await this.usersService.findByIdOrFail(userId);
    // Only SUPER_ADMIN can lock another ADMIN; nobody can lock SUPER_ADMIN via this endpoint
    if (user.roles?.includes(UserRole.SUPER_ADMIN)) {
      throw new ForbiddenActionException();
    }
    if (
      user.roles?.includes(UserRole.ADMIN) &&
      !actorRoles.includes(UserRole.SUPER_ADMIN)
    ) {
      throw new ForbiddenActionException();
    }
    const updated = await this.usersService.setStatus(
      user.id,
      UserStatus.LOCKED,
    );
    await this.tokenService.revokeAllUserRefreshTokens(user.id);

    try {
      await this.mailService.send({
        template: 'ACCOUNT_LOCKED',
        to: user.email,
        variables: { message: 'Your account has been locked' },
      });
    } catch {
      // Mail failure should not block the lock operation
    }
    await this.notificationCenter.dispatch({
      type: NotificationType.ACCOUNT_LOCKED,
      meta: { userId: user.id },
      context: {
        userId: user.id,
        title: 'Account locked',
        body: 'Your account has been locked by an administrator',
      },
    });

    this.events.emit('user.locked', {
      userId: user.id,
      actorId,
      lockedAt: new Date().toISOString(),
    });

    this.audit.info({
      action: 'admin.user.lock',
      outcome: 'success',
      actorId,
      resourceType: 'user',
      resourceId: user.id,
    });

    return {
      message: 'Account locked successfully',
      data: {
        userId: updated.id,
        status: updated.status,
        notificationQueued: true,
      },
    };
  }

  async unlockUser(actorId: string, actorRoles: UserRole[], userId: string) {
    this.assertCan(actorRoles, Permission.DELETE_ACCOUNT);
    const user = await this.usersService.findByIdOrFail(userId);
    // Only SUPER_ADMIN can unlock another ADMIN; nobody can unlock SUPER_ADMIN via this endpoint
    if (user.roles?.includes(UserRole.SUPER_ADMIN)) {
      throw new ForbiddenActionException();
    }
    if (
      user.roles?.includes(UserRole.ADMIN) &&
      !actorRoles.includes(UserRole.SUPER_ADMIN)
    ) {
      throw new ForbiddenActionException();
    }
    const updated = await this.usersService.setStatus(
      user.id,
      UserStatus.ACTIVE,
    );

    try {
      await this.mailService.send({
        template: 'ACCOUNT_UNLOCKED',
        to: user.email,
        variables: { message: 'Your account has been unlocked' },
      });
    } catch {
      // Mail failure should not block the unlock operation
    }
    await this.notificationCenter.dispatch({
      type: NotificationType.ACCOUNT_UNLOCKED,
      meta: { userId: user.id },
      context: {
        userId: user.id,
        title: 'Account unlocked',
        body: 'Your account has been unlocked',
      },
    });

    this.events.emit('user.unlocked', {
      userId: user.id,
      actorId,
    });

    this.audit.info({
      action: 'admin.user.unlock',
      outcome: 'success',
      actorId,
      resourceType: 'user',
      resourceId: user.id,
    });

    return {
      message: 'Account unlocked successfully',
      data: {
        userId: updated.id,
        status: updated.status,
        notificationQueued: true,
      },
    };
  }

  async deleteUser(actorId: string, actorRoles: UserRole[], userId: string) {
    this.assertCan(actorRoles, Permission.DELETE_ACCOUNT);
    if (userId === actorId) {
      throw new ForbiddenActionException();
    }
    const user = await this.usersService.findByIdOrFail(userId);
    // Only SUPER_ADMIN can delete another ADMIN; nobody can delete SUPER_ADMIN
    if (user.roles?.includes(UserRole.SUPER_ADMIN)) {
      throw new ForbiddenActionException();
    }
    if (
      user.roles?.includes(UserRole.ADMIN) &&
      !actorRoles.includes(UserRole.SUPER_ADMIN)
    ) {
      throw new ForbiddenActionException();
    }
    // If target is a seller, enforce the same pre-flight checks as DSAR
    if (user.roles?.includes(UserRole.SELLER)) {
      await this.assertSellerCanBeDeleted(user.id);
    }

    const email = user.email;

    await this.usersService.softDelete(user.id);
    await this.tokenService.revokeAllUserRefreshTokens(user.id);

    // C4: nobody has confirmed an unclaimed sub-account, its address belongs to a stranger: no "your account was deleted" mail
    if (user.status !== UserStatus.PENDING_ACTIVATION) {
      try {
        await this.mailService.send({
          template: 'ACCOUNT_DELETED',
          to: email,
          variables: { message: 'Your account has been deleted' },
        });
      } catch {
        // Mail failure should not block the delete operation
      }
    }
    await this.notificationCenter.dispatch({
      type: NotificationType.ACCOUNT_DELETED,
      meta: { userId: user.id },
      context: {
        userId: user.id,
        title: 'Account deleted',
        body: 'Your account has been removed from the system',
      },
    });

    this.events.emit('user.deleted', {
      userId: user.id,
      email,
      actorId,
    });

    this.audit.info({
      action: 'admin.user.delete',
      outcome: 'success',
      actorId,
      resourceType: 'user',
      resourceId: user.id,
      meta: {
        email,
        // C4: a deleted sub-account gives its slot back to the owner (same transaction as the delete)
        ...(user.parentAccountId
          ? { parentAccountId: user.parentAccountId, subAccountSlotReleased: true }
          : {}),
      },
    });

    return {
      message: 'Account deleted successfully',
      data: null,
    };
  }

  /**
   * Runs the same 4 pre-flight checks as the DSAR seller closure flow.
   * Throws SellerAccountClosureBlockedException (HTTP 409) if the seller
   * still has unresolved obligations.
   */
  private async assertSellerCanBeDeleted(userId: string): Promise<void> {
    const shop = await this.shops.findOne({ where: { ownerId: userId } });

    const [activeOrders, openRmas, pendingPayouts, wallet] = await Promise.all([
      shop
        ? this.orders.count({
            where: { shopId: shop.id, status: In(ACTIVE_ORDER_STATUSES) },
          })
        : Promise.resolve(0),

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

      this.payoutRequests.count({
        where: { userId, status: In(PENDING_PAYOUT_STATUSES) },
      }),

      this.wallets.findOne({ where: { userId } }),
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
  }

  private assertCan(roles: UserRole[], permission: Permission): void {
    if (!this.rbac.can(roles, permission)) {
      throw new ForbiddenActionException();
    }
  }
}
