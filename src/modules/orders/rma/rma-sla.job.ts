import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import {
  RMA_SLA_ADMIN_DISPUTE_HOURS,
  RMA_SLA_BUYER_CONFIRM_HOURS,
  RMA_SLA_BUYER_DISPUTE_HOURS,
  RMA_SLA_BUYER_SHIP_HOURS,
  RMA_SLA_SELLER_GOODS_RETURN_HOURS,
  RMA_SLA_BUYER_GOODS_CONFIRM_HOURS,
  RMA_SLA_SELLER_INSPECT_HOURS,
  RMA_SLA_SELLER_RECEIVE_HOURS,
  RMA_SLA_SELLER_REFUND_HOURS,
  RMA_SLA_SELLER_REVIEW_HOURS,
} from '../../../common/constants/order.constants';
import { RmaStatus } from '../../../common/constants/rma-status';
import { SETTLEMENT_IANA_TZ } from '../../commission/settlement-time';
import { RmaRepository } from './rma.repository';
import { RmaService } from './rma.service';

function hoursAgo(hours: number): Date {
  return new Date(Date.now() - hours * 3600_000);
}

@Injectable()
export class RmaSlaJob {
  constructor(
    private readonly rmaRepo: RmaRepository,
    private readonly rmaService: RmaService,
    @InjectPinoLogger(RmaSlaJob.name)
    private readonly logger: PinoLogger,
  ) {}

  /** Hourly GMT+8 — escalate stalled RMA steps + auto-close und disputed rejects. */
  @Cron(CronExpression.EVERY_HOUR, { timeZone: SETTLEMENT_IANA_TZ })
  async run(): Promise<void> {
    await this.escalateBatch(
      [RmaStatus.REQUESTED, RmaStatus.PENDING],
      RMA_SLA_SELLER_REVIEW_HOURS,
      'Seller has not reviewed RMA request',
    );
    await this.escalateBatch(
      [RmaStatus.APPROVED],
      RMA_SLA_BUYER_SHIP_HOURS,
      'Buyer has not shipped the return',
    );
    await this.escalateReturnShipped();
    await this.escalateBatch(
      [RmaStatus.RETURN_RECEIVED],
      RMA_SLA_SELLER_INSPECT_HOURS,
      'Seller has not completed return inspection',
    );
    await this.escalateBatch(
      [RmaStatus.DISPUTED],
      RMA_SLA_ADMIN_DISPUTE_HOURS,
      'Admin/CS has not resolved the dispute',
    );
    await this.escalateBatch(
      [RmaStatus.REFUND_PENDING],
      RMA_SLA_SELLER_REFUND_HOURS,
      'Seller has not marked refund as sent',
    );
    await this.escalateBatch(
      [RmaStatus.REFUND_SENT],
      RMA_SLA_BUYER_CONFIRM_HOURS,
      'Buyer has not confirmed refund receipt',
    );
    await this.escalateBatch(
      [RmaStatus.GOODS_RETURN_PENDING],
      RMA_SLA_SELLER_GOODS_RETURN_HOURS,
      'Seller has not shipped rejected goods back to buyer',
    );
    await this.escalateBatch(
      [RmaStatus.GOODS_RETURN_SHIPPED],
      RMA_SLA_BUYER_GOODS_CONFIRM_HOURS,
      'Buyer has not confirmed goods returned',
    );
    await this.autoCloseReturnRejected();
  }

  private async escalateBatch(
    statuses: RmaStatus[],
    hours: number,
    reason: string,
  ): Promise<void> {
    const rows = await this.rmaRepo.findStaleForSla({
      statuses,
      before: hoursAgo(hours),
      limit: 100,
    });
    for (const rma of rows) {
      try {
        await this.rmaService.escalateStale(rma, reason);
      } catch (err) {
        this.logger.warn(
          { err, rmaId: rma.id },
          '[RmaSlaJob] escalate failed',
        );
      }
    }
    if (rows.length) {
      this.logger.info(
        { count: rows.length, statuses, hours },
        '[RmaSlaJob] escalated batch',
      );
    }
  }

  private async escalateReturnShipped(): Promise<void> {
    const rows = await this.rmaRepo.findStaleForSla({
      statuses: [RmaStatus.RETURN_SHIPPED],
      before: hoursAgo(RMA_SLA_SELLER_RECEIVE_HOURS),
      useReturnShippedAt: true,
      limit: 100,
    });
    for (const rma of rows) {
      try {
        await this.rmaService.escalateStale(
          rma,
          'Seller has not confirmed return received',
        );
      } catch (err) {
        this.logger.warn(
          { err, rmaId: rma.id },
          '[RmaSlaJob] escalate return-shipped failed',
        );
      }
    }
  }

  private async autoCloseReturnRejected(): Promise<void> {
    const rows = await this.rmaRepo.findReturnRejectedPastDisputeWindow(
      hoursAgo(RMA_SLA_BUYER_DISPUTE_HOURS),
      100,
    );
    for (const rma of rows) {
      try {
        // escalate first for visibility, then close
        await this.rmaService.escalateStale(
          rma,
          'Buyer did not open dispute within window',
        );
        await this.rmaService.autoCloseReturnRejected(rma.id);
      } catch (err) {
        this.logger.warn(
          { err, rmaId: rma.id },
          '[RmaSlaJob] auto-close return-rejected failed',
        );
      }
    }
  }
}
