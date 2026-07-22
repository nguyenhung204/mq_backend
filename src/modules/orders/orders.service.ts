import { Injectable } from '@nestjs/common';
import { OrderStatus } from '../../common/constants/order-status';
import { Permission, PermissionScope } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import {
  ForbiddenActionException,
  OrderNotFoundException,
} from '../../common/errors/domain.exceptions';
import { PaginationInput, toPaginatedData } from '../../common/pagination';
import { RbacService } from '../../common/rbac/rbac.service';
import { ShopsService } from '../shops/shops.service';
import { OrderItem } from './entities/order-item.entity';
import { OrderItemRepository } from './order-item.repository';
import { OrderStatusHistoryRepository } from './order-status-history.repository';
import { toOrderView } from './order.mapper';
import { OrderRepository } from './order.repository';

@Injectable()
export class OrdersService {
  constructor(
    private readonly orderRepo: OrderRepository,
    private readonly itemRepo: OrderItemRepository,
    private readonly historyRepo: OrderStatusHistoryRepository,
    private readonly shopsService: ShopsService,
    private readonly rbac: RbacService,
  ) {}

  async list(
    actorId: string,
    actorRoles: UserRole[],
    input: PaginationInput & { status?: OrderStatus },
  ) {
    if (!this.rbac.can(actorRoles, Permission.VIEW_ORDER)) {
      throw new ForbiddenActionException();
    }

    const scope = this.rbac.getScope(actorRoles, Permission.VIEW_ORDER);
    let buyerId: string | undefined;
    let shopId: string | undefined;

    if (scope === PermissionScope.SELF) {
      buyerId = actorId;
    } else if (scope === PermissionScope.SHOP) {
      const shop =
        await this.shopsService.resolveShopForInventoryActor(actorId);
      shopId = shop.id;
    }

    const result = await this.orderRepo.list({
      buyerId,
      shopId,
      status: input.status,
      page: input.page,
      pageSize: input.pageSize,
    });

    const itemsByOrder = await this.groupItems(result.items.map((o) => o.id));

    return {
      message: 'Orders retrieved successfully',
      data: toPaginatedData(
        result.items.map((o) => toOrderView(o, itemsByOrder.get(o.id) ?? [])),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async getById(actorId: string, actorRoles: UserRole[], orderId: string) {
    if (!this.rbac.can(actorRoles, Permission.VIEW_ORDER)) {
      throw new ForbiddenActionException();
    }

    const order = await this.orderRepo.findById(orderId);
    if (!order) throw new OrderNotFoundException();

    await this.assertCanView(actorId, actorRoles, order.buyerId, order.shopId);

    const [items, history] = await Promise.all([
      this.itemRepo.findByOrderId(order.id),
      this.historyRepo.findByOrderId(order.id),
    ]);

    return {
      message: 'Order retrieved successfully',
      data: toOrderView(order, items, history),
    };
  }

  private async assertCanView(
    actorId: string,
    actorRoles: UserRole[],
    buyerId: string,
    shopId: string,
  ): Promise<void> {
    const scope = this.rbac.getScope(actorRoles, Permission.VIEW_ORDER);
    if (scope === PermissionScope.ALL) return;
    if (scope === PermissionScope.SELF && actorId === buyerId) return;
    if (scope === PermissionScope.SHOP) {
      const shop =
        await this.shopsService.resolveShopForInventoryActor(actorId);
      if (shop.id === shopId) return;
    }
    throw new OrderNotFoundException();
  }

  private async groupItems(
    orderIds: string[],
  ): Promise<Map<string, OrderItem[]>> {
    const items = await this.itemRepo.findByOrderIds(orderIds);
    const map = new Map<string, OrderItem[]>();
    for (const item of items) {
      const list = map.get(item.orderId) ?? [];
      list.push(item);
      map.set(item.orderId, list);
    }
    return map;
  }
}
