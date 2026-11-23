import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../../common/constants/permissions';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { normalizePagination } from '../../../common/pagination';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { AdminListSettlementsQueryDto } from '../dto/list-settlements-query.dto';
import { SellerSettlementService } from './seller-settlement.service';

@ApiTags('SettlementAdmin')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/settlements')
export class AdminSettlementsController {
  constructor(private readonly settlements: SellerSettlementService) {}

  @Get()
  @RequirePermissions(Permission.VIEW_TRANSACT)
  @ApiOperation({
    summary:
      'Admin/Accountant list settlements cross-shop (optional shopId + status)',
  })
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: AdminListSettlementsQueryDto,
  ) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.settlements.listAdmin(user.id, user.roles, {
      status: query.status,
      shopId: query.shopId,
      ...pagination,
    });
  }
}
