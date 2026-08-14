import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { AdminDashboardService } from './admin-dashboard.service';
import { AdminChartQueryDto, TopShopsQueryDto } from './dto/admin-chart-query.dto';
import { CronJobsService } from './cron-jobs.service';
import {
  AdminDashboardQueryDto,
  parseDashboardSections,
} from './dto/admin-dashboard-query.dto';

@ApiTags('AdminDashboard')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/dashboard')
export class AdminDashboardController {
  constructor(
    private readonly dashboard: AdminDashboardService,
    private readonly cronJobs: CronJobsService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'Admin overview — permission-aware queue counts and optional snapshot KPIs',
  })
  get(@CurrentUser() actor: AuthUser, @Query() query: AdminDashboardQueryDto) {
    const sections = parseDashboardSections(query.sections);
    return this.dashboard.build(actor.roles, sections);
  }

  @Get('gmv-chart')
  @RequirePermissions(Permission.VIEW_ORDER)
  @ApiOperation({ summary: 'GMV time series (delivered orders) — daily or monthly' })
  gmvChart(@CurrentUser() actor: AuthUser, @Query() query: AdminChartQueryDto) {
    return this.dashboard.getGmvChart(actor.roles, query.range);
  }

  @Get('orders-chart')
  @RequirePermissions(Permission.VIEW_ORDER)
  @ApiOperation({ summary: 'Orders count time series — daily or monthly' })
  ordersChart(@CurrentUser() actor: AuthUser, @Query() query: AdminChartQueryDto) {
    return this.dashboard.getOrdersChart(actor.roles, query.range);
  }

  @Get('order-status')
  @RequirePermissions(Permission.VIEW_ORDER)
  @ApiOperation({ summary: 'Order status distribution (pie chart data)' })
  orderStatus(@CurrentUser() actor: AuthUser, @Query() query: AdminChartQueryDto) {
    return this.dashboard.getOrderStatusDistribution(actor.roles, query.range);
  }

  @Get('top-shops')
  @RequirePermissions(Permission.VIEW_ORDER)
  @ApiOperation({ summary: 'Top shops by delivered revenue' })
  topShops(@CurrentUser() actor: AuthUser, @Query() query: TopShopsQueryDto) {
    return this.dashboard.getTopShops(actor.roles, {
      range: query.range,
      limit: query.limit,
    });
  }

  @Get('new-users-chart')
  @RequirePermissions(Permission.VIEW_USERS)
  @ApiOperation({ summary: 'New user registrations time series' })
  newUsersChart(@CurrentUser() actor: AuthUser, @Query() query: AdminChartQueryDto) {
    return this.dashboard.getNewUsersChart(actor.roles, query.range);
  }

  @Get('cron-jobs')
  @RequirePermissions(Permission.VIEW_AUDIT_LOG)
  @ApiOperation({
    summary:
      'List automatic scheduled tasks with next-run countdown (ops overview)',
  })
  cronJobsList() {
    const jobs = this.cronJobs.getAll();
    return {
      message: 'Scheduled tasks retrieved successfully',
      data: {
        jobs,
        serverTime: new Date().toISOString(),
        count: jobs.length,
      },
    };
  }
}
