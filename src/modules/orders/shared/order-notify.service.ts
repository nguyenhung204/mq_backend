import { Injectable } from '@nestjs/common';
import {
  NotificationMeta,
  NotificationType,
} from '../../../common/constants/notification-type';
import {
  DispatchContext,
  NotificationCenter,
} from '../../notifications/notification-center.service';

/**
 * Soft-fail in-app notifications for order flows.
 * Catalog decides ROLE / USER / SHOP_ROLE targets — never fan-out inserts.
 */
@Injectable()
export class OrderNotifyService {
  constructor(private readonly center: NotificationCenter) {}

  async dispatch(input: {
    type: NotificationType;
    meta?: NotificationMeta | null;
    context?: DispatchContext;
  }): Promise<void> {
    await this.center.dispatch({
      type: input.type,
      meta: input.meta ?? undefined,
      context: input.context,
    });
  }

  async toUser(
    userId: string,
    title: string,
    body: string,
    type: NotificationType,
    meta?: NotificationMeta | null,
  ): Promise<void> {
    if (!userId) return;
    await this.center.dispatch({
      type,
      meta: meta ?? undefined,
      context: {
        userId,
        buyerId: userId,
        shopId: meta?.shopId,
        title,
        body,
      },
    });
  }

  async toShopOwner(
    shopId: string,
    title: string,
    body: string,
    type: NotificationType,
    meta?: NotificationMeta | null,
    opts?: { skipUserId?: string | null },
  ): Promise<void> {
    if (!shopId) return;
    await this.center.dispatch({
      type,
      meta: meta ?? undefined,
      context: {
        shopId,
        skipUserId: opts?.skipUserId ?? null,
        title,
        body,
      },
    });
  }
}
