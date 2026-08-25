import { Injectable } from '@nestjs/common';
import {
  NotificationMeta,
  NotificationType,
} from '../../common/constants/notification-type';
import {
  DispatchContext,
  NotificationCenter,
} from '../notifications/notification-center.service';

/**
 * Soft-fail in-app notifications for wallet / MLM / commission flows.
 * Catalog decides targets — money paths must not fail because notify failed.
 */
@Injectable()
export class WalletNotifyService {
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
      context: { userId, buyerId: userId, shopId: meta?.shopId, title, body },
    });
  }

  async toPayoutStaff(
    title: string,
    body: string,
    type: NotificationType,
    meta?: NotificationMeta | null,
  ): Promise<void> {
    await this.center.dispatch({
      type,
      meta: meta ?? undefined,
      context: { title, body },
    });
  }
}
