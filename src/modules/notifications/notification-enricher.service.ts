import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Order } from '../orders/entities/order.entity';
import { Shop } from '../shops/entities/shop.entity';
import { User } from '../users/entities/user.entity';
import { Notification } from './entities/notification.entity';

/**
 * Resolves IDs stored in notification meta into human-readable names.
 * Called at read-time — does NOT modify persisted data.
 *
 * Supported meta keys → resolved name key:
 *   orderId  → orderCode   (order.code)
 *   shopId   → shopName    (shop.name)
 *   userId   → userName    (user.fullName ?? user.email)
 */
@Injectable()
export class NotificationEnricherService {
  constructor(
    @InjectRepository(Order) private readonly orders: Repository<Order>,
    @InjectRepository(Shop) private readonly shops: Repository<Shop>,
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {}

  /**
   * Enrich a single notification's meta into a names map.
   * Returns an object like { orderCode: 'ORD-001', shopName: 'My Shop', userName: 'Nguyen Van A' }.
   */
  async enrichOne(
    notification: Notification,
  ): Promise<Record<string, string>> {
    return this.enrichBatch([notification]).then((map) => map.get(notification.id) ?? {});
  }

  /**
   * Batch-enrich a list of notifications — one query per entity type,
   * regardless of how many notifications are in the list (no N+1).
   */
  async enrichBatch(
    notifications: Notification[],
  ): Promise<Map<string, Record<string, string>>> {
    // Collect unique IDs per type
    const orderIds = new Set<string>();
    const shopIds = new Set<string>();
    const userIds = new Set<string>();

    for (const n of notifications) {
      if (!n.meta) continue;
      if (n.meta.orderId) orderIds.add(n.meta.orderId);
      if (n.meta.shopId) shopIds.add(n.meta.shopId);
      if (n.meta.userId) userIds.add(n.meta.userId);
    }

    // Batch fetch in parallel
    const [orderRows, shopRows, userRows] = await Promise.all([
      orderIds.size > 0
        ? this.orders.find({ where: { id: In([...orderIds]) }, select: ['id', 'code'] })
        : Promise.resolve([] as Pick<Order, 'id' | 'code'>[]),
      shopIds.size > 0
        ? this.shops.find({ where: { id: In([...shopIds]) }, select: ['id', 'name'] })
        : Promise.resolve([] as Pick<Shop, 'id' | 'name'>[]),
      userIds.size > 0
        ? this.users.find({ where: { id: In([...userIds]) }, select: ['id', 'fullName', 'email'] })
        : Promise.resolve([] as Pick<User, 'id' | 'fullName' | 'email'>[]),
    ]);

    const orderById = new Map(orderRows.map((o) => [o.id, o.code]));
    const shopById = new Map(shopRows.map((s) => [s.id, s.name]));
    const userById = new Map(
      userRows.map((u) => [u.id, u.fullName ?? u.email]),
    );

    // Build per-notification names map
    const result = new Map<string, Record<string, string>>();
    for (const n of notifications) {
      const names: Record<string, string> = {};
      if (n.meta?.orderId && orderById.has(n.meta.orderId)) {
        names.orderCode = orderById.get(n.meta.orderId)!;
      }
      if (n.meta?.shopId && shopById.has(n.meta.shopId)) {
        names.shopName = shopById.get(n.meta.shopId)!;
      }
      if (n.meta?.userId && userById.has(n.meta.userId)) {
        names.userName = userById.get(n.meta.userId)!;
      }
      result.set(n.id, names);
    }
    return result;
  }
}
