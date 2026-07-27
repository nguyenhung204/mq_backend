import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MlmRankPromotionService } from './mlm-rank-promotion.service';

@Injectable()
export class MlmRankReconcileJob {
  constructor(
    private readonly promotion: MlmRankPromotionService,
    private readonly audit: AuditLogger,
    @InjectPinoLogger(MlmRankReconcileJob.name)
    private readonly logger: PinoLogger,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async reconcileHourly(): Promise<void> {
    try {
      const result = await this.promotion.reconcileBatch({ limit: 200 });
      this.logger.info(
        {
          checked: result.checked,
          promoted: result.promotedUsers.length,
        },
        '[MlmRankReconcileJob] Hourly reconcile completed',
      );
      if (result.promotedUsers.length > 0) {
        this.audit.info({
          action: 'mlm.rank.reconcile.cron',
          outcome: 'success',
          meta: {
            checked: result.checked,
            promotedUsers: result.promotedUsers,
          },
        });
      }
    } catch (err) {
      this.logger.error(
        { err },
        '[MlmRankReconcileJob] Hourly reconcile failed',
      );
      this.audit.error({
        action: 'mlm.rank.reconcile.cron',
        outcome: 'failure',
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
