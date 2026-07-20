import { Injectable } from '@nestjs/common';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';

export type AuditOutcome = 'success' | 'failure' | 'denied';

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
 * Structured audit / business event logger (Pino).
 * Keeps a consistent shape so logs stay readable across modules.
 */
@Injectable()
export class AuditLogger {
  constructor(
    @InjectPinoLogger(AuditLogger.name)
    private readonly logger: PinoLogger,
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
      return;
    }
    if (level === 'warn') {
      this.logger.warn(payload, message);
      return;
    }
    this.logger.error(payload, message);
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
