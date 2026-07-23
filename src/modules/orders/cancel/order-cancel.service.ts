import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  CANCELLABLE_ORDER_STATUSES,
  OrderStatus,
} from '../../common/constants/order-status';
import { Permission } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import {
  OrderNotCancellableException,
  OrderNotFoundException,
} from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MailService } from '../../infra/mail/mail.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ShopsRepository } from '../shops/shops.repository';
import { UsersService } from '../users/users.service';
import { Order } from './entities/order.entity';
import { OrderAccessService } from './order-access.service';
import { OrderItemRepository } from './order-item.repository';
import { OrderStatusHistoryRepository } from './order-status-history.repository';
import { OrderStockService } from './order-stock.service';
import { OrderRepository } from './order.repository';
import { OrdersService } from './orders.service';

@Injectable()
export class OrderCancelService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly orderRepo: OrderRepository,
    private readonly itemRepo: OrderItemRepository,
    private readonly historyRepo: OrderStatusHistoryRepository,
    private readonly stock: OrderStockService,
    private readonly ordersService: OrdersService,
    private readonly access: OrderAccessService,
    private readonly shopsRepo: ShopsRepository,
    private readonly usersService: UsersService,
    private readonly notifications: NotificationsService,
    private readonly mailService: MailService,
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
    this.access.requireReviewScope(actorRoles, Permission.CANCEL_ORDER);
    return this.cancel(actorId, actorRoles, orderId, reason, {
      adminPath: true,
    });
  }

  /**
   * Cron / system auto-cancel unpaid PENDING.
   * Returns false if order missing or no longer PENDING.
   */
  async cancelExpiredPending(
    orderId: string,
    reason: string,
  ): Promise<boolean> {
    const updated = await this.dataSource.transaction(async (manager) => {
      const order = await manager.findOne(Order, {
        where: { id: orderId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!order || order.status !== OrderStatus.PENDING) {
        return null;
      }
      return this.releaseAndMarkCancelled(order, reason, null, manager);
    });
    if (!updated) return false;
    await this.notifySellerCancelled(updated, reason);
    return true;
  }

  private async cancel(
    actorId: string,
    actorRoles: UserRole[],
    orderId: string,
    reason: string,
    opts: { adminPath: boolean },
  ) {
    this.access.requirePermission(actorRoles, Permission.CANCEL_ORDER);

    const existing = await this.orderRepo.findById(orderId);
    if (!existing) throw new OrderNotFoundException();

    if (!opts.adminPath) {
      await this.access.assertResourceAccess({
        actorId,
        actorRoles,
        permission: Permission.CANCEL_ORDER,
        buyerId: existing.buyerId,
        shopId: existing.shopId,
        allowApprove: true,
      });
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
      return this.releaseAndMarkCancelled(order, reason, actorId, manager);
    });

    // Buyer self-cancel: no buyer notify. Seller/Admin cancel: in-app + email to buyer.
    if (opts.adminPath || actorId !== updated.buyerId) {
      await this.notifyBuyerCancelled(updated, reason);
    }
    // Always in-app notify shop owner (skip if they were the actor).
    await this.notifySellerCancelled(updated, reason, actorId);

    this.audit.info({
      action: opts.adminPath ? 'admin.order.cancel' : 'order.cancel',
      outcome: 'success',
      actorId,
      resourceType: 'order',
      resourceId: updated.id,
      meta: { reason, shopId: updated.shopId },
    });

    return {
      message: 'Order cancelled successfully',
      data: await this.ordersService.toDetailView(updated),
    };
  }

  private async releaseAndMarkCancelled(
    order: Order,
    reason: string,
    actorId: string | null,
    manager: EntityManager,
  ): Promise<Order> {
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

  /** In-app only — shop owner when an order on their shop is cancelled. */
  private async notifySellerCancelled(
    order: Order,
    reason: string,
    actorId?: string | null,
  ): Promise<void> {
    try {
      const shop = await this.shopsRepo.findById(order.shopId);
      if (!shop?.ownerId) return;
      if (actorId && shop.ownerId === actorId) return;

      await this.notifications.create({
        userId: shop.ownerId,
        title: 'Order cancelled',
        body: `Order ${order.code} was cancelled: ${reason}`,
      });
    } catch {
      // non-blocking
    }
  }
}
