import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DataSource } from 'typeorm';
import {
  canTransitionOrderStatus,
  OrderStatus,
  SHIPPING_PROGRESS_STATUSES,
} from '../../../common/constants/order-status';
import { NotificationType } from '../../../common/constants/notification-type';
import { Permission } from '../../../common/constants/permissions';
import { UserRole } from '../../../common/constants/user-role';
import {
  OrderInvalidTransitionException,
  OrderNotFoundException,
} from '../../../common/errors/domain.exceptions';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import {
  ORDER_DELIVERED_EVENT,
} from '../../../common/constants/order-events';
import { Order } from '../entities/order.entity';
import { OrderAccessService } from '../shared/order-access.service';
import { OrderItemRepository } from '../shared/order-item.repository';
import { OrderNotifyService } from '../shared/order-notify.service';
import { OrderStatusHistoryRepository } from '../shared/order-status-history.repository';
import { OrderStockService } from '../shared/order-stock.service';
import { OrderRepository } from '../shared/order.repository';
import { OrdersService } from '../orders.service';

@Injectable()
export class OrderStatusService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly orderRepo: OrderRepository,
    private readonly itemRepo: OrderItemRepository,
    private readonly historyRepo: OrderStatusHistoryRepository,
    private readonly stock: OrderStockService,
    private readonly ordersService: OrdersService,
    private readonly access: OrderAccessService,
    private readonly orderNotify: OrderNotifyService,
    private readonly audit: AuditLogger,
    private readonly events: EventEmitter2,
  ) {}

  async updateStatus(
    actorId: string,
    actorRoles: UserRole[],
    orderId: string,
    nextStatus: OrderStatus,
    note?: string,
  ) {
    this.access.requirePermission(actorRoles, Permission.UPDATE_ORDER);
    // A5: CONFIRMED and DELIVERED decide commission-eligible sales, so they
    // need the payment-confirmation grant (SELLER/ADMIN/SUPER_ADMIN). WAREHOUSE
    // and CS keep PACKED/SHIPPED only.
    if (
      nextStatus === OrderStatus.CONFIRMED ||
      nextStatus === OrderStatus.DELIVERED
    ) {
      this.access.requirePermission(
        actorRoles,
        Permission.CONFIRM_ORDER_PAYMENT,
      );
    }
    if (
      !SHIPPING_PROGRESS_STATUSES.includes(
        nextStatus as (typeof SHIPPING_PROGRESS_STATUSES)[number],
      )
    ) {
      throw new OrderInvalidTransitionException();
    }

    const existing = await this.orderRepo.findById(orderId);
    if (!existing) throw new OrderNotFoundException();
    await this.access.hideFromStrangers(actorId, actorRoles, existing, new OrderNotFoundException());

    await this.access.assertResourceAccess({
      actorId,
      actorRoles,
      permission: Permission.UPDATE_ORDER,
      shopId: existing.shopId,
    });
    // M-2: for commission-relevant steps the shop check must come from the
    // payment-confirmation grant itself, so a SELLER+WAREHOUSE account cannot
    // borrow WAREHOUSE's ALL scope on UPDATE_ORDER to touch another shop.
    if (
      nextStatus === OrderStatus.CONFIRMED ||
      nextStatus === OrderStatus.DELIVERED
    ) {
      await this.access.assertResourceAccess({
        actorId,
        actorRoles,
        permission: Permission.CONFIRM_ORDER_PAYMENT,
        shopId: existing.shopId,
      });
    }

    if (!canTransitionOrderStatus(existing.status, nextStatus)) {
      throw new OrderInvalidTransitionException();
    }

    const updated = await this.dataSource.transaction(async (manager) => {
      const order = await manager.findOne(Order, {
        where: { id: orderId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!order) throw new OrderNotFoundException();
      if (!canTransitionOrderStatus(order.status, nextStatus)) {
        throw new OrderInvalidTransitionException();
      }

      const fromStatus = order.status;
      order.status = nextStatus;

      if (nextStatus === OrderStatus.DELIVERED) {
        // MQ-01: a manual order was delivered on the date the admin typed (it may be past or future)
        order.deliveredAt = order.manualCompletedAt ?? new Date();
        if (order.manualCompletedAt) order.manualRecordedAt = new Date();
        const items = await this.itemRepo.findByOrderId(order.id, manager);
        await this.stock.consumeReserved(
          items.map((i) => ({
            variantId: i.variantId,
            warehouseId: i.warehouseId,
            quantity: i.quantity,
          })),
          manager,
        );
        // Settlement + referral + rank wait for sales eligibility
        // (paid + delivered + RMA window + no active RMA).
      }

      const saved = await this.orderRepo.save(order, manager);
      await this.historyRepo.insert(
        {
          orderId: saved.id,
          fromStatus,
          toStatus: nextStatus,
          actorId,
          note: note ?? null,
        },
        manager,
      );
      return saved;
    });

    if (updated.status === OrderStatus.DELIVERED) {
      // Fire-and-forget after commit — listeners must not roll back DELIVERED
      try {
        this.events.emit(ORDER_DELIVERED_EVENT, {
          orderId: updated.id,
          buyerId: updated.buyerId,
          shopId: updated.shopId,
          subtotal: updated.subtotal,
        });
      } catch (err) {
        this.audit.error({
          action: 'order.delivered.emit',
          outcome: 'failure',
          actorId,
          resourceType: 'order',
          resourceId: updated.id,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }

    await this.notifyBuyer(updated);

    this.audit.info({
      action: 'order.status.update',
      outcome: 'success',
      actorId,
      resourceType: 'order',
      resourceId: updated.id,
      meta: { status: updated.status, shopId: updated.shopId },
    });

    return {
      message: 'Order status updated successfully',
      data: await this.ordersService.toDetailView(updated),
    };
  }

  private async notifyBuyer(order: Order): Promise<void> {
    await this.orderNotify.toUser(
      order.buyerId,
      'Order status updated',
      `Order ${order.code} is now ${order.status}`,
      NotificationType.ORDER_STATUS_UPDATED,
      { orderId: order.id, shopId: order.shopId, status: order.status },
    );
  }
}
