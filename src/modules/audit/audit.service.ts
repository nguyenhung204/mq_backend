import { Injectable } from '@nestjs/common';
import { toPaginatedData } from '../../common/pagination';
import {
  describeAuditAction,
  describeAuditOutcome,
} from '../../infra/logging/audit-labels';
import {
  AuditFileEntry,
  AuditFileStore,
  AuditQueryFilter,
} from '../../infra/logging/audit-file.store';

export type AuditLogView = AuditFileEntry & {
  title: string;
  summary: string;
  category: string;
  outcomeLabel: string;
};

@Injectable()
export class AuditService {
  constructor(private readonly auditFileStore: AuditFileStore) {}

  async list(filter: AuditQueryFilter) {
    const result = await this.auditFileStore.query(filter);
    const items = result.items.map((item) => this.toView(item));
    return {
      message: 'Audit logs retrieved successfully',
      data: toPaginatedData(items, result.total, {
        page: result.page,
        pageSize: result.pageSize,
      }),
    };
  }

  private toView(entry: AuditFileEntry): AuditLogView {
    const copy = describeAuditAction(entry.action);
    return {
      ...entry,
      title: copy.title,
      summary: copy.summary,
      category: copy.category,
      outcomeLabel: describeAuditOutcome(entry.outcome),
    };
  }
}
