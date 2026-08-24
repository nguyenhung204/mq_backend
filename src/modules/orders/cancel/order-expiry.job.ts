import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import {
  ORDER_BILL_SELLER_REVIEW_HOURS,
  ORDER_PAID_NO_SHIP_HOURS,
  ORDER_UNPAID_NO_BILL_EXPIRE_HOURS,
} from '../../../common/constants/order.constants';
import { SETTLEMENT_IANA_TZ } from '../../commission/settlement-time';
import { OrderFulfillmentComplaintsService } from '../fulfillment/order-fulfillment-complaints.service';
import { OrderCancelService } from './order-cancel.service';
import { unpaidNoBillCutoffAt } from './unpaid-no-bill';
import { OffPlatformPaymentService } from '../payment/off-platform-payment.service';
import { OrderRepository } from '../shared/order.repository';

@Injectable()
export class OrderExpiryJob {
  constructor(
    private readonly orderRepo: OrderRepository,
    private readonly cancelService: OrderCancelService,
    private readonly offPlatformPayment: OffPlatformPaymentService,
    private readonly fulfillmentComplaints: OrderFulfillmentComplaintsService,
    @InjectPinoLogger(OrderExpiryJob.name)
    private readonly logger: PinoLogger,
  ) {}

  /**
   * 03:00 GMT+8 daily — escalate paid-no-ship; retry unpaid-no-bill (hourly is primary).
   */
  @Cron(CronExpression.EVERY_DAY_AT_3AM, { timeZone: SETTLEMENT_IANA_TZ })
  async expirePendingOrders(): Promise<void> {
    await this.cancelUnpaidNoBill();
    await this.escalatePaidNoShip();
  }

  /**
   * Hourly GMT+8 — cancel PENDING with no bill after 72 elapsed hours;
   * escalate stale payment-proof reviews (48h from first bill).
   */
  @Cron(CronExpression.EVERY_HOUR, { timeZone: SETTLEMENT_IANA_TZ })
  async runHourlyPaymentSla(): Promise<void> {
    await this.cancelUnpaidNoBill();
    await this.escalateStaleProofReviews();
  }

  private async cancelUnpaidNoBill(): Promise<void> {
    const before = unpaidNoBillCutoffAt();

    const expired = await this.orderRepo.findUnpaidNoBillExpired(before, 100);
    if (expired.length === 0) return;

    this.logger.info(
      { count: expired.length, before },
      '[OrderExpiryJob] Cancelling PENDING orders with no payment proof',
    );

    const reason = `Auto-cancelled: unpaid PENDING (no payment proof) over ${ORDER_UNPAID_NO_BILL_EXPIRE_HOURS} hours`;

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

  private async escalateStaleProofReviews(): Promise<void> {
    const uploadedBefore = new Date();
    uploadedBefore.setUTCHours(
      uploadedBefore.getUTCHours() - ORDER_BILL_SELLER_REVIEW_HOURS,
    );

    const stale = await this.orderRepo.findStaleProofPendingReview(
      uploadedBefore,
      100,
    );
    if (stale.length === 0) return;

    this.logger.info(
      { count: stale.length, uploadedBefore },
      '[OrderExpiryJob] Escalating stale payment proof reviews',
    );

    for (const order of stale) {
      try {
        await this.offPlatformPayment.escalateStaleProof(order);
      } catch (err) {
        this.logger.error(
          { err, orderId: order.id },
          '[OrderExpiryJob] Failed to escalate payment proof',
        );
      }
    }
  }

  private async escalatePaidNoShip(): Promise<void> {
    const paidBefore = new Date();
    paidBefore.setUTCHours(
      paidBefore.getUTCHours() - ORDER_PAID_NO_SHIP_HOURS,
    );

    const overdue = await this.fulfillmentComplaints.findPaidNoShipOverdue(
      paidBefore,
      100,
    );
    if (overdue.length === 0) return;

    this.logger.info(
      { count: overdue.length, paidBefore },
      '[OrderExpiryJob] Escalating paid orders with no shipping progress',
    );

    for (const order of overdue) {
      try {
        await this.fulfillmentComplaints.escalatePaidNoShip(order);
      } catch (err) {
        this.logger.error(
          { err, orderId: order.id },
          '[OrderExpiryJob] Failed to escalate fulfillment',
        );
      }
    }
  }
}
