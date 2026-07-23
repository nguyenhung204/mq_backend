import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../../common/constants/permissions';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { normalizePagination } from '../../../common/pagination';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { ListSettlementsQueryDto } from '../dto/list-settlements-query.dto';
import { SellerSettlementService } from './seller-settlement.service';

@ApiTags('Settlements')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('settlements')
export class SettlementsController {
  constructor(private readonly settlements: SellerSettlementService) {}

  @Get()
  @RequirePermissions(Permission.VIEW_TRANSACT)
  @ApiOperation({
    summary:
      'Seller shop settlements (default PENDING_RECONCILE) — pending revenue to reconcile',
  })
  list(@CurrentUser() user: AuthUser, @Query() query: ListSettlementsQueryDto) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.settlements.listForActor(user.id, user.roles, {
      status: query.status,
      ...pagination,
    });
  }
}
