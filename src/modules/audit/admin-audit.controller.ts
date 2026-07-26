import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../common/constants/permissions';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { normalizePagination } from '../../common/pagination';
import { AuditService } from './audit.service';
import { ListAuditLogsQueryDto } from './dto/list-audit-logs-query.dto';

@ApiTags('AuditAdmin')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/audit-logs')
export class AdminAuditController {
  constructor(private readonly auditService: AuditService) {}

  @Get()
  @RequirePermissions(Permission.VIEW_AUDIT_LOG)
  @ApiOperation({
    summary:
      'List system-changing audit events from JSONL files (mutating actions only)',
  })
  list(@Query() query: ListAuditLogsQueryDto) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.auditService.list({
      ...pagination,
      action: query.action,
      actorId: query.actorId,
      actorEmail: query.actorEmail,
      ip: query.ip,
      outcome: query.outcome,
      resourceType: query.resourceType,
      from: query.from,
      to: query.to,
    });
  }
}
