import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { AdminDashboardService } from './admin-dashboard.service';
import {
  AdminDashboardQueryDto,
  parseDashboardSections,
} from './dto/admin-dashboard-query.dto';

@ApiTags('AdminDashboard')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/dashboard')
export class AdminDashboardController {
  constructor(private readonly dashboard: AdminDashboardService) {}

  @Get()
  @ApiOperation({
    summary:
      'Admin overview — permission-aware queue counts and optional snapshot KPIs',
  })
  get(@CurrentUser() actor: AuthUser, @Query() query: AdminDashboardQueryDto) {
    const sections = parseDashboardSections(query.sections);
    return this.dashboard.build(actor.roles, sections);
  }
}
