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
import { getRankQualifyOrderStatus } from '../../../common/constants/mlm-rank-promotion.constants';
import {
  ORDER_DELIVERED_EVENT,
  ORDER_RANK_QUALIFY_EVENT,
} from '../../../common/constants/order-events';
import { Order } from '../entities/order.entity';
import { OrderAccessService } from '../shared/order-access.service';
import { OrderItemRepository } from '../shared/order-item.repository';
import { OrderNotifyService } from '../shared/order-notify.service';
import { OrderStatusHistoryRepository } from '../shared/order-status-history.repository';
import { OrderStockService } from '../shared/order-stock.service';
import { OrderRepository } from '../shared/order.repository';
import { OrdersService } from '../orders.service';
import { SellerSettlementRepository } from '../settlements/seller-settlement.repository';

@Injectable()
export class OrderStatusService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly orderRepo: OrderRepository,
    private readonly itemRepo: OrderItemRepository,
    private readonly historyRepo: OrderStatusHistoryRepository,
    private readonly settlementRepo: SellerSettlementRepository,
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
    if (
      !SHIPPING_PROGRESS_STATUSES.includes(
        nextStatus as (typeof SHIPPING_PROGRESS_STATUSES)[number],
      )
    ) {
      throw new OrderInvalidTransitionException();
    }

    const existing = await this.orderRepo.findById(orderId);
    if (!existing) throw new OrderNotFoundException();

    await this.access.assertResourceAccess({
      actorId,
      actorRoles,
      permission: Permission.UPDATE_ORDER,
      shopId: existing.shopId,
    });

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
        order.deliveredAt = new Date();
        const items = await this.itemRepo.findByOrderId(order.id);
        await this.stock.consumeReserved(
          items.map((i) => ({
            variantId: i.variantId,
            warehouseId: i.warehouseId,
            quantity: i.quantity,
          })),
          manager,
        );
        await this.settlementRepo.insert(
          {
            shopId: order.shopId,
            orderId: order.id,
            amount: order.subtotal,
            currency: order.currency,
          },
          manager,
        );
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
      // Fire-and-forget after commit — commission failures must not roll back DELIVERED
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

    if (updated.status === getRankQualifyOrderStatus()) {
      try {
        this.events.emit(ORDER_RANK_QUALIFY_EVENT, {
          orderId: updated.id,
          buyerId: updated.buyerId,
          status: updated.status,
        });
      } catch (err) {
        this.audit.error({
          action: 'order.rank_qualify.emit',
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
