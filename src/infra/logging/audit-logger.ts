import { Injectable } from '@nestjs/common';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { getRequestActorIp } from '../../common/request-context';
import { isMutatingAction } from './audit-actions';
import { AuditFileStore, AuditOutcome } from './audit-file.store';
import { AuditLogRepository } from './audit-log.repository';

export type { AuditOutcome } from './audit-file.store';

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
 * Dual-write: Pino (ops) + JSONL file + audit_logs DB for mutating actions.
 */
@Injectable()
export class AuditLogger {
  constructor(
    @InjectPinoLogger(AuditLogger.name)
    private readonly logger: PinoLogger,
    private readonly auditFileStore: AuditFileStore,
    private readonly auditLogRepository: AuditLogRepository,
  ) {}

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
    const meta = this.sanitizeMeta(input.meta);
    const beforeJson = this.sanitizeMeta(input.before ?? undefined) ?? null;
    const afterJson = this.sanitizeMeta(input.after ?? undefined) ?? null;

    const payload = {
      audit: true,
      action: input.action,
      outcome,
      actor: {
        id: input.actorId ?? null,
        email: input.actorEmail ?? null,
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
      this.auditFileStore.append({
        level,
        action: input.action,
        outcome,
        actor: { id: payload.actor.id, email: payload.actor.email },
        resource: payload.resource,
        reason: payload.reason,
        meta,
      });

      void this.auditLogRepository
        .insert({
          level,
          action: input.action,
          outcome,
          actorId: input.actorId ?? null,
          actorEmail: input.actorEmail ?? null,
          actorIp,
          resourceType: input.resourceType ?? null,
          resourceId: input.resourceId ?? null,
          beforeJson,
          afterJson,
          reason: input.reason ?? null,
          meta: meta ?? null,
        })
        .catch((err) => {
          this.logger.error(
            { err, action: input.action },
            '[AuditLogger] Failed to persist audit_logs row',
          );
        });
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
