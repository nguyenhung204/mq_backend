import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  Permission,
  PermissionScope,
} from '../../common/constants/permissions';
import { NotificationType } from '../../common/constants/notification-type';
import { ShopStatus } from '../../common/constants/shop-status';
import { UserRole } from '../../common/constants/user-role';
import {
  ForbiddenActionException,
  ShopNotApprovedException,
  ShopNotFoundException,
  ShopNotPendingException,
  ShopNotSuspendedException,
  UserNotFoundException,
} from '../../common/errors/domain.exceptions';
import { toPaginatedData } from '../../common/pagination';
import { resolvePermissionScope } from '../../common/rbac/role-permission.matrix';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MailService } from '../../infra/mail/mail.service';
import { MailTemplate } from '../../infra/mail/mail.types';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { NotificationsService } from '../notifications/notifications.service';
import { User } from '../users/entities/user.entity';
import { UsersService } from '../users/users.service';
import { Shop } from './entities/shop.entity';
import { ListShopsFilter, ShopsRepository } from './shops.repository';
import { ShopsService } from './shops.service';

@Injectable()
export class AdminShopsService {
  constructor(
    private readonly shopsRepository: ShopsRepository,
    private readonly shopsService: ShopsService,
    private readonly usersService: UsersService,
    private readonly notificationsService: NotificationsService,
    private readonly mailService: MailService,
    private readonly audit: AuditLogger,
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  /**
   * Read access for shop review (Admin) OR payout shop picker (Accountant).
   * Seller SHOP-scoped PAYOUT_SELLER must not list all shops.
   */
  assertCanReadAdminShops(actor: AuthUser): void {
    const reviewScope = resolvePermissionScope(
      actor.roles,
      Permission.APPROVE_SELLER,
    );
    if (reviewScope !== PermissionScope.NONE) {
      return;
    }
    const payoutScope = resolvePermissionScope(
      actor.roles,
      Permission.PAYOUT_SELLER,
    );
    if (
      payoutScope === PermissionScope.ALL ||
      payoutScope === PermissionScope.APPROVE
    ) {
      return;
    }
    // WAREHOUSE/ADMIN with ALL inventory access need shop list for shop picker
    const inventoryScope = resolvePermissionScope(
      actor.roles,
      Permission.VIEW_INVENTORY,
    );
    if (inventoryScope === PermissionScope.ALL) {
      return;
    }
    throw new ForbiddenActionException();
  }

  async list(actor: AuthUser, filter: ListShopsFilter) {
    this.assertCanReadAdminShops(actor);
    const result = await this.shopsRepository.list(filter);

    // Batch fetch owners to avoid N+1
    const ownerIds = [...new Set(result.items.map((s) => s.ownerId))];
    const owners = await Promise.all(ownerIds.map((id) => this.usersService.findById(id)));
    const ownerById = new Map(owners.filter(Boolean).map((u) => [u!.id, u!]));

    return {
      message: 'Shops retrieved successfully',
      data: toPaginatedData(
        result.items.map((shop) => this.shopsService.toShopView(shop, ownerById.get(shop.ownerId))),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async getById(actor: AuthUser, shopId: string) {
    this.assertCanReadAdminShops(actor);
    const shop = await this.findShopOrFail(shopId);
    const owner = await this.usersService.findById(shop.ownerId);
    return {
      message: 'Shop retrieved successfully',
      data: this.shopsService.toShopView(shop, owner),
    };
  }

  async approve(actorId: string, shopId: string) {
    const shop = await this.findShopOrFail(shopId);
    if (shop.status !== ShopStatus.PENDING) {
      throw new ShopNotPendingException();
    }

    const approved = await this.dataSource.transaction(async (manager) => {
      const owner = await manager.findOne(User, {
        where: { id: shop.ownerId },
      });
      if (!owner) {
        throw new UserNotFoundException();
      }

      shop.status = ShopStatus.APPROVED;
      shop.rejectionReason = null;
      const savedShop = await manager.save(Shop, shop);

      if (!owner.roles.includes(UserRole.SELLER)) {
        owner.roles = [...owner.roles, UserRole.SELLER];
        await manager.save(User, owner);
      }

      return savedShop;
    });

    const message =
      'Your shop has been approved. You are now a seller on MQ Shopping.';
    await this.notifyOwner(approved, {
      title: 'Shop approved',
      body: `Your shop "${approved.name}" has been approved. You are now a seller`,
      template: 'SHOP_APPROVED',
      message,
      type: NotificationType.SHOP_APPROVED,
    });

    // Remind seller to set up bank info for receiving payouts
    await this.notificationsService.create({
      userId: approved.ownerId,
      title: 'Set up your bank account',
      body: 'Please update your bank account information to receive payouts. Go to Shop Settings → Bank Info.',
      type: NotificationType.SHOP_BANK_INFO_REMINDER,
      meta: { shopId: approved.id },
    });

    this.audit.info({
      action: 'admin.shop.approve',
      outcome: 'success',
      actorId,
      resourceType: 'shop',
      resourceId: approved.id,
      meta: { ownerId: approved.ownerId },
    });

    return {
      message: 'Shop approved successfully',
      data: this.shopsService.toShopView(approved),
    };
  }

  async reject(actorId: string, shopId: string, reason: string) {
    const shop = await this.findShopOrFail(shopId);
    if (shop.status !== ShopStatus.PENDING) {
      throw new ShopNotPendingException();
    }

    shop.status = ShopStatus.REJECTED;
    shop.rejectionReason = reason;
    const saved = await this.shopsRepository.save(shop);

    await this.notifyOwner(saved, {
      title: 'Shop application rejected',
      body: `Your shop application was rejected: ${reason}`,
      template: 'SHOP_REJECTED',
      message: reason,
      type: NotificationType.SHOP_REJECTED,
    });

    this.audit.info({
      action: 'admin.shop.reject',
      outcome: 'success',
      actorId,
      resourceType: 'shop',
      resourceId: saved.id,
      reason,
    });

    return {
      message: 'Shop application rejected',
      data: this.shopsService.toShopView(saved),
    };
  }

  async violationLock(actorId: string, shopId: string, reason?: string) {
    const shop = await this.findShopOrFail(shopId);
    if (shop.status !== ShopStatus.APPROVED) {
      throw new ShopNotApprovedException();
    }

    shop.status = ShopStatus.REJECTED;
    shop.violationFlag = true;
    shop.isSuspended = true;
    shop.rejectionReason = reason ?? 'Policy violation';
    const saved = await this.shopsRepository.save(shop);

    await this.notifyOwner(saved, {
      title: 'Shop suspended',
      body: 'Your shop has been suspended due to a policy violation. Please contact the administrator',
      template: 'SHOP_SUSPENDED',
      message: saved.rejectionReason ?? 'Policy violation',
      type: NotificationType.SHOP_SUSPENDED,
    });

    this.audit.warn({
      action: 'admin.shop.violation_lock',
      outcome: 'success',
      actorId,
      resourceType: 'shop',
      resourceId: saved.id,
      reason: saved.rejectionReason ?? undefined,
    });

    return {
      message: 'Shop locked for policy violation',
      data: this.shopsService.toShopView(saved),
    };
  }

  /**
   * Clear violation lock and restore APPROVED so the shop can sell again.
   * Only shops suspended via violation-lock (`isSuspended`) can be unlocked.
   */
  async violationUnlock(actorId: string, shopId: string) {
    const shop = await this.findShopOrFail(shopId);
    if (!shop.isSuspended) {
      throw new ShopNotSuspendedException();
    }

    shop.status = ShopStatus.APPROVED;
    shop.violationFlag = false;
    shop.isSuspended = false;
    shop.rejectionReason = null;
    const saved = await this.shopsRepository.save(shop);

    await this.notifyOwner(saved, {
      title: 'Shop reinstated',
      body: `Your shop "${saved.name}" has been unlocked and is approved again.`,
      template: 'SHOP_APPROVED',
      message:
        'Your shop suspension has been lifted. You can sell on MQ Shopping again.',
      type: NotificationType.SHOP_REINSTATED,
    });

    this.audit.info({
      action: 'admin.shop.violation_unlock',
      outcome: 'success',
      actorId,
      resourceType: 'shop',
      resourceId: saved.id,
    });

    return {
      message: 'Shop unlocked and restored to APPROVED',
      data: this.shopsService.toShopView(saved),
    };
  }

  private async findShopOrFail(shopId: string): Promise<Shop> {
    const shop = await this.shopsRepository.findById(shopId);
    if (!shop) {
      throw new ShopNotFoundException();
    }
    return shop;
  }

  private async notifyOwner(
    shop: Shop,
    input: {
      title: string;
      body: string;
      template: MailTemplate;
      message: string;
      type: NotificationType;
    },
  ): Promise<void> {
    const owner = await this.usersService.findByIdOrFail(shop.ownerId);

    await this.notificationsService.create({
      userId: shop.ownerId,
      title: input.title,
      body: input.body,
      type: input.type,
      meta: { shopId: shop.id },
    });

    try {
      await this.mailService.send({
        template: input.template,
        to: owner.email,
        variables: {
          shopName: shop.name,
          message: input.message,
        },
      });
    } catch (err) {
      this.audit.error({
        action: 'admin.shop.notify_mail',
        outcome: 'failure',
        resourceType: 'shop',
        resourceId: shop.id,
        reason: 'Failed to send shop notification email',
        meta: {
          template: input.template,
          to: owner.email,
          shopName: shop.name,
        },
        err,
      });
    }
  }
}
