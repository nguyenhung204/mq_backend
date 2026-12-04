import { Injectable } from '@nestjs/common';
import { OrderStatus } from '../../common/constants/order-status';
import { Permission } from '../../common/constants/permissions';
import { RmaStatus } from '../../common/constants/rma-status';
import { UserRole } from '../../common/constants/user-role';
import { OrderNotFoundException } from '../../common/errors/domain.exceptions';
import { PaginationInput, toPaginatedData } from '../../common/pagination';
import { Order } from './entities/order.entity';
import { OrderItem } from './entities/order-item.entity';
import { OrderListView } from './dto/list-orders-query.dto';
import { OrderAccessService } from './shared/order-access.service';
import { OrderItemRepository } from './shared/order-item.repository';
import { OrderStatusHistoryRepository } from './shared/order-status-history.repository';
import { toOrderView } from './shared/order.mapper';
import { OrderRepository } from './shared/order.repository';
import { RmaRepository } from './rma/rma.repository';
import { UsersService } from '../users/users.service';
import { ShopsRepository } from '../shops/shops.repository';

@Injectable()
export class OrdersService {
  constructor(
    private readonly orderRepo: OrderRepository,
    private readonly itemRepo: OrderItemRepository,
    private readonly historyRepo: OrderStatusHistoryRepository,
    private readonly rmaRepo: RmaRepository,
    private readonly access: OrderAccessService,
    private readonly usersService: UsersService,
    private readonly shopsRepository: ShopsRepository,
  ) {}

  async list(
    actorId: string,
    actorRoles: UserRole[],
    input: PaginationInput & { status?: OrderStatus; view?: OrderListView },
  ) {
    const filter = await this.access.resolveListFilter(
      actorId,
      actorRoles,
      Permission.VIEW_ORDER,
      input.view,
    );

    const result = await this.orderRepo.list({
      buyerId: filter.buyerId,
      shopId: filter.shopId,
      status: input.status,
      page: input.page,
      pageSize: input.pageSize,
    });

    const itemsByOrder = await this.groupItems(result.items.map((o) => o.id));

    // List keeps rma: null (no N+1). Detail populates via toDetailView.
    return {
      message: 'Orders retrieved successfully',
      data: toPaginatedData(
        result.items.map((o) => toOrderView(o, itemsByOrder.get(o.id) ?? [])),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  /** Cross-shop inbox — VIEW_ORDER ALL (admin / CS / warehouse / accountant). */
  async listAdmin(
    actorId: string,
    actorRoles: UserRole[],
    input: PaginationInput & {
      status?: OrderStatus;
      shopId?: string;
      paymentEscalated?: boolean;
      manual?: boolean;
    },
  ) {
    this.access.requireAllScope(actorRoles, Permission.VIEW_ORDER);
    // N1: staff bound to a shop see that shop only (a requested shopId is ignored, like SELLER)
    const boundShopId = await this.access.resolveStaffListShopId(actorId, actorRoles);

    const result = await this.orderRepo.list({
      shopId: boundShopId ?? input.shopId,
      status: input.status,
      paymentEscalated: input.paymentEscalated,
      manual: input.manual,
      page: input.page,
      pageSize: input.pageSize,
    });

    const itemsByOrder = await this.groupItems(result.items.map((o) => o.id));

    // Batch fetch buyers and shops to enrich names (no N+1)
    const buyerIds = [...new Set(result.items.map((o) => o.buyerId))];
    const shopIds = [...new Set(result.items.map((o) => o.shopId))];

    const [buyers, shops] = await Promise.all([
      Promise.all(buyerIds.map((id) => this.usersService.findById(id))),
      Promise.all(shopIds.map((id) => this.shopsRepository.findById(id))),
    ]);
    const buyerById = new Map(buyers.filter(Boolean).map((u) => [u!.id, u!]));
    const shopById = new Map(shops.filter(Boolean).map((s) => [s!.id, s!]));

    return {
      message: 'Orders retrieved successfully',
      data: toPaginatedData(
        result.items.map((o) =>
          toOrderView(o, itemsByOrder.get(o.id) ?? [], undefined, null, {
            buyerName: buyerById.get(o.buyerId)?.fullName ?? null,
            shopName: shopById.get(o.shopId)?.name ?? null,
          }),
        ),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async getById(actorId: string, actorRoles: UserRole[], orderId: string) {
    this.access.requirePermission(actorRoles, Permission.VIEW_ORDER);

    const order = await this.orderRepo.findById(orderId);
    if (!order) throw new OrderNotFoundException();

    await this.access.assertResourceAccess({
      actorId,
      actorRoles,
      permission: Permission.VIEW_ORDER,
      buyerId: order.buyerId,
      shopId: order.shopId,
      deniedAs: 'not_found',
    });

    return {
      message: 'Order retrieved successfully',
      data: await this.toDetailView(order),
    };
  }

  /** Shared items + history + latest RMA for mutations / detail. */
  async toDetailView(order: Order) {
    const [items, history, rma] = await Promise.all([
      this.itemRepo.findByOrderId(order.id),
      this.historyRepo.findByOrderId(order.id),
      this.rmaRepo.findLatestByOrderId(order.id),
    ]);

    let shopName: string | null = null;
    let shopOwnerEmail: string | null = null;
    const goodsReturnPath =
      rma?.status === RmaStatus.GOODS_RETURN_PENDING ||
      rma?.status === RmaStatus.GOODS_RETURN_SHIPPED;

    if (goodsReturnPath) {
      const shop = await this.shopsRepository.findById(order.shopId);
      shopName = shop?.name ?? null;
      if (shop?.ownerId) {
        const owner = await this.usersService.findById(shop.ownerId);
        shopOwnerEmail = owner?.email ?? null;
      }
    }

    return toOrderView(order, items, history, rma, {
      shopName,
      shopOwnerEmail,
    });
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
