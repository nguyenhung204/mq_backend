import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { NotificationType } from '../../common/constants/notification-type';
import {
  ORDER_DELIVERED_EVENT,
  OrderDeliveredPayload,
} from '../../common/constants/order-events';
import { NotificationsService } from '../notifications/notifications.service';
import { ShopsRepository } from './shops.repository';

/**
 * Sends a reminder notification to the shop owner if they have not
 * configured bank info yet when a DELIVERED order creates a settlement.
 * Fires at most once per shop (checks if bank info is null).
 */
@Injectable()
export class ShopBankInfoReminderListener {
  constructor(
    private readonly shopsRepository: ShopsRepository,
    private readonly notifications: NotificationsService,
  ) {}

  @OnEvent(ORDER_DELIVERED_EVENT)
  async handle(payload: OrderDeliveredPayload): Promise<void> {
    const shop = await this.shopsRepository.findById(payload.shopId);
    if (!shop || shop.bankInfo) return;

    // Send reminder to shop owner
    await this.notifications.create({
      userId: shop.ownerId,
      title: 'Bank info required for payouts',
      body: `Your shop "${shop.name}" has earned revenue but no bank account is configured. Please update your bank info to receive payouts.`,
      type: NotificationType.SHOP_BANK_INFO_REMINDER,
      meta: { shopId: shop.id },
    });
  }
}
