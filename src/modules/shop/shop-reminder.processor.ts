import { Injectable, Logger } from '@nestjs/common';
import { ShopNotificationService } from './shop-notification.service';
import { ShopRepository } from './shop.repository';

/**
 * BullMQ-shaped repeatable job: daily digest for OPEN NEW_APPLICATION tickets.
 * Cron from SHOP_REMINDER_CRON (default 0 9 * * *).
 */
@Injectable()
export class ShopReminderProcessor {
  private readonly logger = new Logger(ShopReminderProcessor.name);

  constructor(
    private readonly shops: ShopRepository,
    private readonly notify: ShopNotificationService,
  ) {}

  async runPendingDigest(): Promise<{ reminded: number }> {
    const open = this.shops.listOpenTickets('NEW_APPLICATION');
    if (!open.length) {
      this.logger.debug('shop.pending-reminder: no open tickets');
      return { reminded: 0 };
    }
    const now = new Date();
    for (const t of open) t.lastReminderAt = now;
    await this.notify.enqueuePendingDigest(open.map((t) => t.id));
    return { reminded: open.length };
  }
}
