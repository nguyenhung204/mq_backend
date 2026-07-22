import { Injectable } from '@nestjs/common';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { isMutatingAction } from './audit-actions';
import { AuditFileStore, AuditOutcome } from './audit-file.store';

export type { AuditOutcome } from './audit-file.store';

export interface AuditLogInput {
  action: string;
  outcome?: AuditOutcome;
  actorId?: string | null;
  actorEmail?: string | null;
  resourceType?: string;
  resourceId?: string | null;
  reason?: string;
  meta?: Record<string, unknown>;
}

/**
 * Structured audit / business event logger.
 * Dual-write: Pino (ops) + JSONL file for mutating system actions (admin view).
 */
@Injectable()
export class AuditLogger {
  constructor(
    @InjectPinoLogger(AuditLogger.name)
    private readonly logger: PinoLogger,
    private readonly auditFileStore: AuditFileStore,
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

    const payload = {
      audit: true,
      action: input.action,
      outcome,
      actor: {
        id: input.actorId ?? null,
        email: input.actorEmail ?? null,
      },
      resource: {
        type: input.resourceType ?? null,
        id: input.resourceId ?? null,
      },
      reason: input.reason ?? null,
      meta: input.meta ?? undefined,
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
        actor: payload.actor,
        resource: payload.resource,
        reason: payload.reason,
        meta: this.sanitizeMeta(input.meta),
      });
    }
  }

  private sanitizeMeta(
    meta?: Record<string, unknown>,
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
