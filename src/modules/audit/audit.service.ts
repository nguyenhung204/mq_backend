import { Injectable } from '@nestjs/common';
import { toPaginatedData } from '../../common/pagination';
import {
  describeAuditAction,
  describeAuditOutcome,
} from '../../infra/logging/audit-labels';
import {
  AuditLogQueryFilter,
  AuditLogRepository,
} from '../../infra/logging/audit-log.repository';
import { AuditLog } from '../../infra/logging/audit-log.entity';

export type AuditLogView = {
  id: string;
  ts: string;
  level: string;
  action: string;
  outcome: string;
  actor: { id: string | null; email: string | null; ip: string | null };
  resource: { type: string | null; id: string | null };
  reason: string | null;
  meta?: Record<string, unknown> | null;
  beforeJson: Record<string, unknown> | null;
  afterJson: Record<string, unknown> | null;
  title: string;
  summary: string;
  category: string;
  outcomeLabel: string;
};

@Injectable()
export class AuditService {
  constructor(private readonly auditLogRepository: AuditLogRepository) {}

  async list(filter: AuditLogQueryFilter) {
    const result = await this.auditLogRepository.query(filter);
    const items = result.items.map((item) => this.toView(item));
    return {
      message: 'Audit logs retrieved successfully',
      data: toPaginatedData(items, result.total, {
        page: result.page,
        pageSize: result.pageSize,
      }),
    };
  }

  private toView(entry: AuditLog): AuditLogView {
    const copy = describeAuditAction(entry.action);
    return {
      id: entry.id,
      ts: entry.ts.toISOString(),
      level: entry.level,
      action: entry.action,
      outcome: entry.outcome,
      actor: {
        id: entry.actorId,
        email: entry.actorEmail,
        ip: entry.actorIp,
      },
      resource: {
        type: entry.resourceType,
        id: entry.resourceId,
      },
      reason: entry.reason,
      meta: entry.meta,
      beforeJson: entry.beforeJson,
      afterJson: entry.afterJson,
      title: copy.title,
      summary: copy.summary,
      category: copy.category,
      outcomeLabel: describeAuditOutcome(entry.outcome),
    };
  }
}
