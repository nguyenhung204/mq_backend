import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  canTransitionOrderStatus,
  OrderStatus,
  SHIPPING_PROGRESS_STATUSES,
} from '../../common/constants/order-status';
import { Permission, PermissionScope } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import {
  ForbiddenActionException,
  OrderInvalidTransitionException,
  OrderNotFoundException,
} from '../../common/errors/domain.exceptions';
import { RbacService } from '../../common/rbac/rbac.service';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { NotificationsService } from '../notifications/notifications.service';
import { ShopsService } from '../shops/shops.service';
import { Order } from './entities/order.entity';
import { OrderItemRepository } from './order-item.repository';
import { OrderStatusHistoryRepository } from './order-status-history.repository';
import { OrderStockService } from './order-stock.service';
import { toOrderView } from './order.mapper';
import { OrderRepository } from './order.repository';
import { SellerSettlementRepository } from './seller-settlement.repository';

@Injectable()
export class OrderStatusService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly orderRepo: OrderRepository,
    private readonly itemRepo: OrderItemRepository,
    private readonly historyRepo: OrderStatusHistoryRepository,
    private readonly settlementRepo: SellerSettlementRepository,
    private readonly stock: OrderStockService,
    private readonly shopsService: ShopsService,
    private readonly notifications: NotificationsService,
    private readonly rbac: RbacService,
    private readonly audit: AuditLogger,
  ) {}

  async updateStatus(
    actorId: string,
    actorRoles: UserRole[],
    orderId: string,
    nextStatus: OrderStatus,
    note?: string,
  ) {
    if (!this.rbac.can(actorRoles, Permission.UPDATE_ORDER)) {
      throw new ForbiddenActionException();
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

    await this.assertCanUpdateShop(actorId, actorRoles, existing.shopId);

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

    await this.notifyBuyer(updated);

    this.audit.info({
      action: 'order.status.update',
      outcome: 'success',
      actorId,
      resourceType: 'order',
      resourceId: updated.id,
      meta: { status: updated.status, shopId: updated.shopId },
    });

    const [items, history] = await Promise.all([
      this.itemRepo.findByOrderId(updated.id),
      this.historyRepo.findByOrderId(updated.id),
    ]);

    return {
      message: 'Order status updated successfully',
      data: toOrderView(updated, items, history),
    };
  }

  private async assertCanUpdateShop(
    actorId: string,
    actorRoles: UserRole[],
    shopId: string,
  ): Promise<void> {
    const scope = this.rbac.getScope(actorRoles, Permission.UPDATE_ORDER);
    if (scope === PermissionScope.ALL) return;
    if (scope === PermissionScope.SHOP) {
      const shop =
        await this.shopsService.resolveShopForInventoryActor(actorId);
      if (shop.id === shopId) return;
    }
    throw new ForbiddenActionException();
  }

  private async notifyBuyer(order: Order): Promise<void> {
    try {
      await this.notifications.create({
        userId: order.buyerId,
        title: 'Order status updated',
        body: `Order ${order.code} is now ${order.status}`,
      });
    } catch {
      // non-blocking
    }
  }
}
