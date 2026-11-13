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
  static readonly MAX_MONEY_RETENTION_DAYS = 36500;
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
  ) {
    const { warning } = AuditCleanupJob.parseMoneyRetention(
      process.env.AUDIT_MONEY_RETENTION_DAYS,
    );
    if (warning) this.logger.warn(warning);
  }

  /**
   * AUDIT_MONEY_RETENTION_DAYS: a plain integer in [90, 36500]. Anything else
   * (empty, NaN, "1e3", negative, below the generic window, absurdly large)
   * falls back to the default with a warning, so a typo can never break the
   * nightly purge (Invalid Date) or silently shorten retention.
   */
  static parseMoneyRetention(raw: string | undefined): {
    days: number;
    warning?: string;
  } {
    const v = raw?.trim();
    if (!v) return { days: AuditCleanupJob.DEFAULT_MONEY_RETENTION_DAYS };
    const n = /^\d{1,9}$/.test(v) ? Number(v) : NaN;
    if (
      Number.isInteger(n) &&
      n >= AuditCleanupJob.RETENTION_DAYS &&
      n <= AuditCleanupJob.MAX_MONEY_RETENTION_DAYS
    ) {
      return { days: n };
    }
    return {
      days: AuditCleanupJob.DEFAULT_MONEY_RETENTION_DAYS,
      warning: `AUDIT_MONEY_RETENTION_DAYS=${JSON.stringify(raw)} is invalid (integer ${AuditCleanupJob.RETENTION_DAYS}-${AuditCleanupJob.MAX_MONEY_RETENTION_DAYS} required); using ${AuditCleanupJob.DEFAULT_MONEY_RETENTION_DAYS}`,
    };
  }

  static moneyRetentionDays(raw = process.env.AUDIT_MONEY_RETENTION_DAYS): number {
    return AuditCleanupJob.parseMoneyRetention(raw).days;
  }

  /** The purge statement and its parameters (cutoffs computed from `now`). */
  static buildPurge(now: Date, moneyDays: number): { sql: string; params: unknown[] } {
    const day = 24 * 60 * 60 * 1000;
    return {
      sql: `DELETE FROM audit_logs
          WHERE action <> ALL($2::text[])
            AND (
              (ts < $1 AND NOT EXISTS (
                SELECT 1 FROM unnest($3::text[]) p WHERE starts_with(audit_logs.action, p)))
              OR
              (ts < $4 AND EXISTS (
                SELECT 1 FROM unnest($3::text[]) p WHERE starts_with(audit_logs.action, p)))
            )`,
      params: [
        new Date(now.getTime() - AuditCleanupJob.RETENTION_DAYS * day),
        [...AuditCleanupJob.RETAINED_ACTIONS],
        [...MONEY_ACTION_PREFIXES],
        new Date(now.getTime() - moneyDays * day),
      ],
    };
  }

  @Cron('0 3 * * *', { timeZone: SETTLEMENT_IANA_TZ })
  async purgeOldAuditLogs(): Promise<void> {
    const now = new Date();
    const moneyDays = AuditCleanupJob.moneyRetentionDays();
    const { sql, params } = AuditCleanupJob.buildPurge(now, moneyDays);
    const cutoff = params[0] as Date;
    const moneyCutoff = params[3] as Date;

    try {
      // Money actions (S1) outlive the generic window; the explicit
      // RETAINED_ACTIONS list is never purged.
      await this.dataSource.query(sql, params);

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
