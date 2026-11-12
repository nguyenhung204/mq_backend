import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { DataSource } from 'typeorm';
import { SETTLEMENT_IANA_TZ } from '../../modules/commission/settlement-time';

/**
 * Purges audit_logs rows older than RETENTION_DAYS every night at 03:00 GMT+8.
 */
@Injectable()
export class AuditCleanupJob {
  private static readonly RETENTION_DAYS = 90;
  /**
   * Money-integrity records that admins must still be able to act on after the
   * generic retention window (late orders, stuck commission reversals,
   * payouts paid out but not reconciled).
   */
  static readonly RETAINED_ACTIONS = [
    'commission.late_order',
    'commission.reversal.failed',
    'admin.wallet.payout.unreconciled',
  ] as const;

  constructor(
    private readonly dataSource: DataSource,
    @InjectPinoLogger(AuditCleanupJob.name)
    private readonly logger: PinoLogger,
  ) {}

  @Cron('0 3 * * *', { timeZone: SETTLEMENT_IANA_TZ })
  async purgeOldAuditLogs(): Promise<void> {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - AuditCleanupJob.RETENTION_DAYS);

    try {
      await this.dataSource.query(
        `DELETE FROM audit_logs WHERE ts < $1 AND action <> ALL($2::text[])`,
        [cutoff, [...AuditCleanupJob.RETAINED_ACTIONS]],
      );

      this.logger.info(
        { cutoff },
        `[AuditCleanupJob] Purged audit_logs rows older than ${AuditCleanupJob.RETENTION_DAYS} days`,
      );
    } catch (err) {
      this.logger.error(
        { err, cutoff },
        '[AuditCleanupJob] Failed to purge audit_logs',
      );
    }
  }
}
