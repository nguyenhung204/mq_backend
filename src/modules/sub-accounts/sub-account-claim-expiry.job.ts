import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { SubAccountsCoreService } from './sub-accounts-core.service';

/** An unclaimed (PENDING_ACTIVATION) sub-account lives 7 days. */
export const SUB_ACCOUNT_CLAIM_TTL_DAYS = 7;
const BATCH = 500;
/** a fixed key for the session-level lock (one expiry sweep at a time across all API instances) */
export const SUB_ACCOUNT_EXPIRY_LOCK_KEY = 7_730_041;
const LOCK_KEY = SUB_ACCOUNT_EXPIRY_LOCK_KEY;

/**
 * C4: frees the e-mail and gives the owner's slot back for sub-accounts nobody claimed within 7 days. Hourly. Safe to repeat
 * and to run beside a claim, a decline or an admin delete: each row goes through `discardPending`, which only acts on a row that
 * is still PENDING_ACTIVATION under its row lock. Two instances never sweep at once (advisory lock on ONE dedicated
 * connection: lock and unlock must run on the same session).
 */
@Injectable()
export class SubAccountClaimExpiryJob {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly core: SubAccountsCoreService,
    private readonly audit: AuditLogger,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async runScheduled(): Promise<void> {
    try {
      await this.sweep();
    } catch (err) {
      this.audit.error({
        action: 'user.sub_account.expire',
        outcome: 'failure',
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** Returns how many reservations were released (0 when another sweep holds the lock). */
  async sweep(): Promise<number> {
    const qr = this.dataSource.createQueryRunner();
    await qr.connect();
    let released = 0;
    const failed = new Set<string>();
    try {
      const [{ locked }] = (await qr.query('SELECT pg_try_advisory_lock($1) AS locked', [LOCK_KEY])) as Array<{ locked: boolean }>;
      if (!locked) return 0;
      try {
        // a row that throws is skipped for the rest of this sweep (and reported), so one poison row can neither abort the
        // sweep nor keep first place in the ORDER BY and starve the newer rows behind it
        for (;;) {
          const rows: Array<{ id: string }> = await this.dataSource.query(
            `SELECT id FROM users
              WHERE status = 'PENDING_ACTIVATION' AND created_at < now() - ($1 || ' days')::interval
                AND id <> ALL($2::uuid[])
              ORDER BY created_at LIMIT ${BATCH}`,
            [String(SUB_ACCOUNT_CLAIM_TTL_DAYS), [...failed]],
          );
          if (rows.length === 0) break;
          let progress = 0;
          for (const r of rows) {
            try {
              if (await this.core.discardPending(r.id, 'EXPIRED')) {
                released += 1;
                progress += 1;
              }
            } catch (err) {
              failed.add(r.id);
              progress += 1; // skipped: the next select excludes it
              this.audit.warn({
                action: 'user.sub_account.expire',
                outcome: 'failure',
                resourceType: 'user',
                resourceId: r.id,
                reason: err instanceof Error ? err.message : String(err),
              });
            }
          }
          if (progress === 0) break; // every row of the batch was claimed / deleted meanwhile: the next sweep sees the rest
        }
      } finally {
        await qr.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
      }
    } finally {
      await qr.release();
    }
    if (released > 0) {
      this.audit.info({
        action: 'user.sub_account.expire',
        outcome: 'success',
        meta: { released, ttlDays: SUB_ACCOUNT_CLAIM_TTL_DAYS },
      });
    }
    return released;
  }
}
