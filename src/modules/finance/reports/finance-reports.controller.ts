import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../../common/constants/permissions';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import {
  ExportFinanceReportDto,
  ListFinanceTransactionsQueryDto,
} from '../dto/finance-report.dto';
import { FinanceReportsService } from './finance-reports.service';

@ApiTags('FinanceReports')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('finance')
export class FinanceReportsController {
  constructor(private readonly reports: FinanceReportsService) {}

  @Get('transactions')
  @RequirePermissions(Permission.VIEW_TRANSACT)
  @ApiOperation({
    summary: 'List finance transactions (orders + payouts) with role isolation',
  })
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: ListFinanceTransactionsQueryDto,
  ) {
    return this.reports.list(actor, query);
  }

  @Post('reports/export')
  @RequirePermissions(Permission.EXPORT_REPORT)
  @ApiOperation({
    summary: 'Export finance report to CSV/XLSX (uploaded to MinIO)',
  })
  export(
    @CurrentUser() actor: AuthUser,
    @Body() dto: ExportFinanceReportDto,
  ) {
    return this.reports.export(actor, dto);
  }
}
