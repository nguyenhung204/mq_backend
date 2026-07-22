import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  CANCELLABLE_ORDER_STATUSES,
  OrderStatus,
} from '../../common/constants/order-status';
import { Permission, PermissionScope } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import {
  ForbiddenActionException,
  OrderNotCancellableException,
  OrderNotFoundException,
} from '../../common/errors/domain.exceptions';
import { RbacService } from '../../common/rbac/rbac.service';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MailService } from '../../infra/mail/mail.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ShopsService } from '../shops/shops.service';
import { UsersService } from '../users/users.service';
import { Order } from './entities/order.entity';
import { OrderItemRepository } from './order-item.repository';
import { OrderStatusHistoryRepository } from './order-status-history.repository';
import { OrderStockService } from './order-stock.service';
import { toOrderView } from './order.mapper';
import { OrderRepository } from './order.repository';

@Injectable()
export class OrderCancelService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly orderRepo: OrderRepository,
    private readonly itemRepo: OrderItemRepository,
    private readonly historyRepo: OrderStatusHistoryRepository,
    private readonly stock: OrderStockService,
    private readonly shopsService: ShopsService,
    private readonly usersService: UsersService,
    private readonly notifications: NotificationsService,
    private readonly mailService: MailService,
    private readonly rbac: RbacService,
    private readonly audit: AuditLogger,
  ) {}

  async cancelAsActor(
    actorId: string,
    actorRoles: UserRole[],
    orderId: string,
    reason: string,
  ) {
    return this.cancel(actorId, actorRoles, orderId, reason, {
      adminPath: false,
    });
  }

  /** Admin/CS force-cancel — still notifies buyer (in-app + email). */
  async cancelAsAdmin(
    actorId: string,
    actorRoles: UserRole[],
    orderId: string,
    reason: string,
  ) {
    if (!this.rbac.can(actorRoles, Permission.CANCEL_ORDER)) {
      throw new ForbiddenActionException();
    }
    const scope = this.rbac.getScope(actorRoles, Permission.CANCEL_ORDER);
    if (
      scope !== PermissionScope.ALL &&
      scope !== PermissionScope.APPROVE
    ) {
      throw new ForbiddenActionException();
    }
    return this.cancel(actorId, actorRoles, orderId, reason, {
      adminPath: true,
    });
  }

  private async cancel(
    actorId: string,
    actorRoles: UserRole[],
    orderId: string,
    reason: string,
    opts: { adminPath: boolean },
  ) {
    if (!this.rbac.can(actorRoles, Permission.CANCEL_ORDER)) {
      throw new ForbiddenActionException();
    }

    const existing = await this.orderRepo.findById(orderId);
    if (!existing) throw new OrderNotFoundException();

    if (!opts.adminPath) {
      await this.assertActorCanCancel(
        actorId,
        actorRoles,
        existing.buyerId,
        existing.shopId,
      );
    }

    if (
      !CANCELLABLE_ORDER_STATUSES.includes(
        existing.status as (typeof CANCELLABLE_ORDER_STATUSES)[number],
      )
    ) {
      throw new OrderNotCancellableException();
    }

    const updated = await this.dataSource.transaction(async (manager) => {
      const order = await manager.findOne(Order, {
        where: { id: orderId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!order) throw new OrderNotFoundException();
      if (
        !CANCELLABLE_ORDER_STATUSES.includes(
          order.status as (typeof CANCELLABLE_ORDER_STATUSES)[number],
        )
      ) {
        throw new OrderNotCancellableException();
      }

      const fromStatus = order.status;
      const items = await this.itemRepo.findByOrderId(order.id);
      await this.stock.release(
        items.map((i) => ({
          variantId: i.variantId,
          quantity: i.quantity,
        })),
        manager,
      );

      order.status = OrderStatus.CANCELLED;
      order.cancelReason = reason;
      const saved = await this.orderRepo.save(order, manager);

      await this.historyRepo.insert(
        {
          orderId: saved.id,
          fromStatus,
          toStatus: OrderStatus.CANCELLED,
          actorId,
          note: reason,
        },
        manager,
      );
      return saved;
    });

    // Buyer self-cancel: no notify. Seller/Admin cancel: in-app + email to buyer.
    if (opts.adminPath || actorId !== updated.buyerId) {
      await this.notifyBuyerCancelled(updated, reason);
    }

    this.audit.info({
      action: opts.adminPath ? 'admin.order.cancel' : 'order.cancel',
      outcome: 'success',
      actorId,
      resourceType: 'order',
      resourceId: updated.id,
      meta: { reason, shopId: updated.shopId },
    });

    const [items, history] = await Promise.all([
      this.itemRepo.findByOrderId(updated.id),
      this.historyRepo.findByOrderId(updated.id),
    ]);

    return {
      message: 'Order cancelled successfully',
      data: toOrderView(updated, items, history),
    };
  }

  private async notifyBuyerCancelled(
    order: Order,
    reason: string,
  ): Promise<void> {
    try {
      await this.notifications.create({
        userId: order.buyerId,
        title: 'Order cancelled',
        body: `Order ${order.code} was cancelled: ${reason}`,
      });
    } catch {
      // non-blocking
    }

    try {
      const buyer = await this.usersService.findById(order.buyerId);
      if (!buyer?.email) return;
      await this.mailService.send({
        template: 'ORDER_CANCELLED',
        to: buyer.email,
        variables: {
          orderCode: order.code,
          message: reason,
        },
      });
    } catch (err) {
      this.audit.error({
        action: 'order.cancel_mail',
        outcome: 'failure',
        resourceType: 'order',
        resourceId: order.id,
        reason: 'Failed to send order cancelled email',
        meta: { toBuyerId: order.buyerId },
        err,
      });
    }
  }

  private async assertActorCanCancel(
    actorId: string,
    actorRoles: UserRole[],
    buyerId: string,
    shopId: string,
  ): Promise<void> {
    const scope = this.rbac.getScope(actorRoles, Permission.CANCEL_ORDER);
    if (scope === PermissionScope.ALL || scope === PermissionScope.APPROVE) {
      return;
    }
    if (scope === PermissionScope.SELF && actorId === buyerId) return;
    if (scope === PermissionScope.SHOP) {
      const shop =
        await this.shopsService.resolveShopForInventoryActor(actorId);
      if (shop.id === shopId) return;
    }
    throw new ForbiddenActionException();
  }
}
