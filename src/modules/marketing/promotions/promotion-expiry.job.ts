import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { SETTLEMENT_IANA_TZ } from '../../commission/settlement-time';
import { PromotionsService } from './promotions.service';

@Injectable()
export class PromotionExpiryJob {
  constructor(
    private readonly promotionsService: PromotionsService,
    @InjectPinoLogger(PromotionExpiryJob.name)
    private readonly logger: PinoLogger,
  ) {}

  /** Top of each hour in GMT+8 — matches admin cron registry preview. */
  @Cron(CronExpression.EVERY_HOUR, { timeZone: SETTLEMENT_IANA_TZ })
  async expirePromotions(): Promise<void> {
    try {
      const count = await this.promotionsService.expireDuePromotions();
      if (count > 0) {
        this.logger.info(
          { count },
          '[PromotionExpiryJob] Marked ACTIVE promotions as EXPIRED',
        );
      }
    } catch (err) {
      this.logger.error(
        { err },
        '[PromotionExpiryJob] Failed to expire promotions',
      );
    }
  }
}
