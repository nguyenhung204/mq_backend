import { Injectable } from '@nestjs/common';
import {
  NotificationMeta,
  NotificationType,
} from '../../../common/constants/notification-type';
import { NotificationsService } from '../../notifications/notifications.service';
import { ShopsRepository } from '../../shops/shops.repository';

/**
 * Soft-fail in-app notifications for order flows.
 * Never throws — callers must not block checkout/cancel/status/RMA on notify errors.
 */
@Injectable()
export class OrderNotifyService {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly shopsRepo: ShopsRepository,
  ) {}

  async toUser(
    userId: string,
    title: string,
    body: string,
    type: NotificationType,
    meta?: NotificationMeta | null,
  ): Promise<void> {
    try {
      await this.notifications.create({
        userId,
        title,
        body,
        type,
        meta,
      });
    } catch {
      // non-blocking
    }
  }

  async toUsers(
    userIds: Iterable<string>,
    title: string,
    body: string,
    type: NotificationType,
    meta?: NotificationMeta | null,
    opts?: { skipUserId?: string | null },
  ): Promise<void> {
    const skip = opts?.skipUserId ?? null;
    const unique = [
      ...new Set(
        [...userIds].filter((id) => Boolean(id) && id !== skip),
      ),
    ];
    await Promise.all(
      unique.map((id) => this.toUser(id, title, body, type, meta)),
    );
  }

  async toShopOwner(
    shopId: string,
    title: string,
    body: string,
    type: NotificationType,
    meta?: NotificationMeta | null,
    opts?: { skipUserId?: string | null },
  ): Promise<void> {
    try {
      const shop = await this.shopsRepo.findById(shopId);
      if (!shop?.ownerId) return;
      if (opts?.skipUserId && shop.ownerId === opts.skipUserId) return;
      await this.toUser(shop.ownerId, title, body, type, meta);
    } catch {
      // non-blocking
    }
  }
}
