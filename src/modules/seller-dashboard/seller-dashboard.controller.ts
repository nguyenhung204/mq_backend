import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import {
  parseDashboardSections,
  SellerDashboardQueryDto,
} from './dto/seller-dashboard-query.dto';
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
      'Seller dashboard — revenue summary, order counts, low-stock alerts',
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
}
