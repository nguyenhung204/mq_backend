import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { DataSource } from 'typeorm';

/**
 * Purges audit_logs rows older than RETENTION_DAYS every night at 03:00.
 */
@Injectable()
export class AuditCleanupJob {
  private static readonly RETENTION_DAYS = 90;

  constructor(
    private readonly dataSource: DataSource,
    @InjectPinoLogger(AuditCleanupJob.name)
    private readonly logger: PinoLogger,
  ) {}

  @Cron('0 3 * * *')
  async purgeOldAuditLogs(): Promise<void> {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - AuditCleanupJob.RETENTION_DAYS);

    try {
      await this.dataSource.query(`DELETE FROM audit_logs WHERE ts < $1`, [
        cutoff,
      ]);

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
