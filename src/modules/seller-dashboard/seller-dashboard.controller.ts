import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { RevenueChartQueryDto } from './dto/revenue-chart-query.dto';
import {
  parseDashboardSections,
  SellerDashboardQueryDto,
} from './dto/seller-dashboard-query.dto';
import { TopProductsQueryDto } from './dto/top-products-query.dto';
import { SellerDashboardService } from './seller-dashboard.service';

@ApiTags('SellerDashboard')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('seller/dashboard')
export class SellerDashboardController {
  constructor(private readonly dashboard: SellerDashboardService) {}

  @Get()
  @RequirePermissions(Permission.VIEW_ORDER)
  @ApiOperation({
    summary:
      'Seller dashboard — revenue summary, order counts, RMA rate, low-stock alerts',
  })
  get(
    @CurrentUser() actor: AuthUser,
    @Query() query: SellerDashboardQueryDto,
  ) {
    const sections = parseDashboardSections(query.sections);
    return this.dashboard.build(actor.id, actor.roles, sections, {
      lowStockThreshold: query.lowStockThreshold,
    });
  }

  @Get('revenue-chart')
  @RequirePermissions(Permission.VIEW_ORDER)
  @ApiOperation({
    summary:
      'Revenue time series — grouped by day (7d/30d) or month (12m), optional previous period comparison',
  })
  revenueChart(
    @CurrentUser() actor: AuthUser,
    @Query() query: RevenueChartQueryDto,
  ) {
    return this.dashboard.getRevenueChart(actor.id, actor.roles, {
      range: query.range,
      comparePrevious: query.comparePrevious === 'true',
    });
  }

  @Get('top-products')
  @RequirePermissions(Permission.VIEW_ORDER)
  @ApiOperation({
    summary: 'Top selling products by quantity sold (delivered orders)',
  })
  topProducts(
    @CurrentUser() actor: AuthUser,
    @Query() query: TopProductsQueryDto,
  ) {
    return this.dashboard.getTopProducts(actor.id, actor.roles, {
      range: query.range,
      limit: query.limit,
    });
  }
}
