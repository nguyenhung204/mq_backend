import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { DataSource } from 'typeorm';
import { SETTLEMENT_IANA_TZ } from '../../modules/commission/settlement-time';
import { MONEY_ACTION_PREFIXES } from './audit-actions';

/**
 * Purges audit_logs rows older than RETENTION_DAYS every night at 03:00 GMT+8.
 */
@Injectable()
export class AuditCleanupJob {
  private static readonly RETENTION_DAYS = 90;
  static readonly DEFAULT_MONEY_RETENTION_DAYS = 365;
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

  /** AUDIT_MONEY_RETENTION_DAYS (default 365), never below the generic window. */
  static moneyRetentionDays(raw = process.env.AUDIT_MONEY_RETENTION_DAYS): number {
    const n = Number.parseInt(raw ?? '', 10);
    if (!Number.isFinite(n) || n <= 0) {
      return AuditCleanupJob.DEFAULT_MONEY_RETENTION_DAYS;
    }
    return Math.max(n, AuditCleanupJob.RETENTION_DAYS);
  }

  @Cron('0 3 * * *', { timeZone: SETTLEMENT_IANA_TZ })
  async purgeOldAuditLogs(): Promise<void> {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - AuditCleanupJob.RETENTION_DAYS);
    const moneyDays = AuditCleanupJob.moneyRetentionDays();
    const moneyCutoff = new Date();
    moneyCutoff.setDate(moneyCutoff.getDate() - moneyDays);

    try {
      // Money actions (S1) outlive the generic window; the explicit
      // RETAINED_ACTIONS list is never purged.
      await this.dataSource.query(
        `DELETE FROM audit_logs
          WHERE action <> ALL($2::text[])
            AND (
              (ts < $1 AND NOT EXISTS (
                SELECT 1 FROM unnest($3::text[]) p WHERE starts_with(audit_logs.action, p)))
              OR
              (ts < $4 AND EXISTS (
                SELECT 1 FROM unnest($3::text[]) p WHERE starts_with(audit_logs.action, p)))
            )`,
        [
          cutoff,
          [...AuditCleanupJob.RETAINED_ACTIONS],
          [...MONEY_ACTION_PREFIXES],
          moneyCutoff,
        ],
      );

      this.logger.info(
        { cutoff, moneyCutoff },
        `[AuditCleanupJob] Purged audit_logs rows older than ${AuditCleanupJob.RETENTION_DAYS} days (money actions: ${moneyDays} days)`,
      );
    } catch (err) {
      this.logger.error(
        { err, cutoff },
        '[AuditCleanupJob] Failed to purge audit_logs',
      );
    }
  }
}
