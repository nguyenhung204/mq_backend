import { Injectable } from '@nestjs/common';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { DataSource } from 'typeorm';
import {
  getRequestActorEmail,
  getRequestActorId,
  getRequestActorIp,
} from '../../common/request-context';
import { isMutatingAction } from './audit-actions';
import { AuditLogRepository } from './audit-log.repository';

export type AuditOutcome = 'success' | 'failure' | 'denied';

export interface AuditLogInput {
  action: string;
  outcome?: AuditOutcome;
  actorId?: string | null;
  actorEmail?: string | null;
  actorIp?: string | null;
  resourceType?: string;
  resourceId?: string | null;
  reason?: string;
  meta?: Record<string, unknown>;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

/**
 * Structured audit / business event logger.
 * Writes to Pino (ops) + audit_logs DB for mutating actions.
 */
@Injectable()
export class AuditLogger {
  private persistFailures = 0;

  constructor(
    @InjectPinoLogger(AuditLogger.name)
    private readonly logger: PinoLogger,
    private readonly auditLogRepository: AuditLogRepository,
    private readonly dataSource: DataSource,
  ) {}

  /** Number of audit_logs inserts that failed since process start (S1). */
  getPersistFailureCount(): number {
    return this.persistFailures;
  }

  info(input: AuditLogInput): void {
    this.write('info', input);
  }

  warn(input: AuditLogInput): void {
    this.write('warn', input);
  }

  error(input: AuditLogInput & { err?: unknown }): void {
    this.write('error', input);
  }

  private write(
    level: 'info' | 'warn' | 'error',
    input: AuditLogInput & { err?: unknown },
  ): void {
    const outcome = input.outcome ?? 'success';
    const message = this.formatMessage(input.action, outcome, input.reason);
    const actorIp = input.actorIp ?? getRequestActorIp();
    const actorId = input.actorId !== undefined ? input.actorId : getRequestActorId();
    const actorEmail =
      input.actorEmail !== undefined ? input.actorEmail : getRequestActorEmail();
    const meta = this.sanitizeMeta(input.meta);
    const beforeJson = this.sanitizeMeta(input.before ?? undefined) ?? null;
    const afterJson = this.sanitizeMeta(input.after ?? undefined) ?? null;

    // Resolve email from DB when actorId is present but email could not be
    // obtained from input or request context (e.g. background workers, ALS
    // context loss in RxJS/Observable pipelines).
    const resolvedEmail: Promise<string | null> =
      actorEmail || !actorId
        ? Promise.resolve(actorEmail ?? null)
        : this.resolveActorEmail(actorId);

    const payload = {
      audit: true,
      action: input.action,
      outcome,
      actor: {
        id: actorId ?? null,
        email: actorEmail ?? null,
        ip: actorIp,
      },
      resource: {
        type: input.resourceType ?? null,
        id: input.resourceId ?? null,
      },
      reason: input.reason ?? null,
      meta: meta ?? undefined,
      before: beforeJson ?? undefined,
      after: afterJson ?? undefined,
      err: input.err,
    };

    if (level === 'info') {
      this.logger.info(payload, message);
    } else if (level === 'warn') {
      this.logger.warn(payload, message);
    } else {
      this.logger.error(payload, message);
    }

    if (isMutatingAction(input.action)) {
      void resolvedEmail
        .then((email) =>
          this.auditLogRepository.insert({
            level,
            action: input.action,
            outcome,
            actorId: actorId ?? null,
            actorEmail: email,
            actorIp,
            resourceType: input.resourceType ?? null,
            resourceId: input.resourceId ?? null,
            beforeJson,
            afterJson,
            reason: input.reason ?? null,
            meta: meta ?? null,
          }),
        )
        .catch((err) => {
          // Never break the request, but never lose the row silently either.
          this.persistFailures += 1;
          this.logger.error(
            {
              err,
              action: input.action,
              resourceType: input.resourceType ?? null,
              resourceId: input.resourceId ?? null,
              persistFailures: this.persistFailures,
            },
            `[AuditLogger] Failed to persist audit_logs row for ${input.action}`,
          );
        });
    }
  }

  /**
   * Lightweight lookup: fetch email from users table by ID.
   * Used as fallback when AsyncLocalStorage context is unavailable
   * (background jobs, queue processors, lost ALS in Observable chains).
   */
  private async resolveActorEmail(actorId: string): Promise<string | null> {
    try {
      const row = await this.dataSource.query<{ email: string }[]>(
        `SELECT email FROM users WHERE id = $1 LIMIT 1`,
        [actorId],
      );
      return row[0]?.email ?? null;
    } catch {
      return null;
    }
  }

  private sanitizeMeta(
    meta?: Record<string, unknown> | null,
  ): Record<string, unknown> | undefined {
    if (!meta) {
      return undefined;
    }
    try {
      return JSON.parse(JSON.stringify(meta)) as Record<string, unknown>;
    } catch {
      return undefined;
    }
  }

  private formatMessage(
    action: string,
    outcome: AuditOutcome,
    reason?: string,
  ): string {
    const base = `audit:${action} [${outcome}]`;
    return reason ? `${base} — ${reason}` : base;
  }
}
