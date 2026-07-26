import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { PromotionsService } from './promotions.service';

@Injectable()
export class PromotionExpiryJob {
  constructor(
    private readonly promotionsService: PromotionsService,
    @InjectPinoLogger(PromotionExpiryJob.name)
    private readonly logger: PinoLogger,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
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
