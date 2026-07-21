import { Injectable } from '@nestjs/common';
import { toPaginatedData } from '../../common/pagination';
import {
  AuditFileStore,
  AuditQueryFilter,
} from '../../infra/logging/audit-file.store';

@Injectable()
export class AuditService {
  constructor(private readonly auditFileStore: AuditFileStore) {}

  async list(filter: AuditQueryFilter) {
    const result = await this.auditFileStore.query(filter);
    return {
      message: 'Audit logs retrieved successfully',
      data: toPaginatedData(result.items, result.total, {
        page: result.page,
        pageSize: result.pageSize,
      }),
    };
  }
}
