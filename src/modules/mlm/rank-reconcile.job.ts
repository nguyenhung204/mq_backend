import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Not, Repository } from 'typeorm';
import { UserStatus } from '../../common/constants/user-status';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { SETTLEMENT_IANA_TZ } from '../commission/settlement-time';
import { User } from '../users/entities/user.entity';
import { MlmRankConfigService } from './mlm-rank-config.service';
import { MlmRankPromotionService } from './mlm-rank-promotion.service';

/**
 * Daily reconciliation job — scans all active users and attempts
 * rank promotion for anyone who qualifies but was missed by
 * the realtime event-driven promotion (e.g. downtime, bugs).
 *
 * Runs at 04:00 GMT+8 daily. Idempotent: tryPromote is a no-op
 * if user doesn't meet the criteria.
 */
@Injectable()
export class RankReconcileJob {
  constructor(
    @InjectRepository(User)
    private readonly users: Repository<User>,
    private readonly promotion: MlmRankPromotionService,
    private readonly rankConfig: MlmRankConfigService,
    private readonly audit: AuditLogger,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_4AM, { timeZone: SETTLEMENT_IANA_TZ })
  async reconcile(): Promise<void> {
    const startedAt = Date.now();
    let promoted = 0;
    let scanned = 0;

    try {
      const maxRank = await this.rankConfig.getMaxRank();

      const candidates = await this.users.find({
        where: {
          status: Not(UserStatus.DELETED),
        },
        order: { mlmRank: 'ASC' },
      });

      scanned = candidates.length;

      // Process from lowest rank upward so cascading promotions
      // propagate correctly within a single pass
      for (const user of candidates) {
        if (user.mlmRank >= maxRank) continue;

        let keepTrying = true;
        while (keepTrying) {
          keepTrying = await this.promotion.tryPromote(user.id);
          if (keepTrying) promoted++;
        }
      }

      const durationMs = Date.now() - startedAt;

      if (promoted > 0) {
        this.audit.info({
          action: 'mlm.rank.reconcile',
          outcome: 'success',
          meta: { scanned, promoted, durationMs },
        });
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.audit.error({
        action: 'mlm.rank.reconcile',
        outcome: 'failure',
        reason,
        meta: { scanned, promoted, durationMs: Date.now() - startedAt },
      });
    }
  }
}
