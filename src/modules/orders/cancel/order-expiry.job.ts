import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { ORDER_PENDING_EXPIRE_DAYS } from '../../../common/constants/order.constants';
import { SETTLEMENT_IANA_TZ } from '../../commission/settlement-time';
import { OrderCancelService } from './order-cancel.service';
import { OrderRepository } from '../shared/order.repository';

@Injectable()
export class OrderExpiryJob {
  constructor(
    private readonly orderRepo: OrderRepository,
    private readonly cancelService: OrderCancelService,
    @InjectPinoLogger(OrderExpiryJob.name)
    private readonly logger: PinoLogger,
  ) {}

  /** 03:00 GMT+8 daily — matches admin cron registry. */
  @Cron(CronExpression.EVERY_DAY_AT_3AM, { timeZone: SETTLEMENT_IANA_TZ })
  async expirePendingOrders(): Promise<void> {
    const before = new Date();
    before.setUTCDate(before.getUTCDate() - ORDER_PENDING_EXPIRE_DAYS);

    const expired = await this.orderRepo.findExpiredPending(before, 100);
    if (expired.length === 0) return;

    this.logger.info(
      { count: expired.length, before },
      '[OrderExpiryJob] Cancelling expired PENDING orders',
    );

    const reason = `Auto-cancelled: unpaid PENDING over ${ORDER_PENDING_EXPIRE_DAYS} days`;

    for (const order of expired) {
      try {
        await this.cancelService.cancelExpiredPending(order.id, reason);
      } catch (err) {
        this.logger.error(
          { err, orderId: order.id },
          '[OrderExpiryJob] Failed to expire order',
        );
      }
    }
  }
}
