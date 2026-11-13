import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../../common/constants/permissions';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { ApprovalAction, ScopedAdminRoute } from '../../../common/decorators/approval-action.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { normalizePagination } from '../../../common/pagination';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import {
  CreateSellerPayoutDto,
  ListSellerPayoutsQueryDto,
  RejectSellerPayoutDto,
} from '../dto/seller-payout.dto';
import { SellerPayoutService } from './seller-payout.service';

@ApiTags('AdminSellerPayouts')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/payouts')
export class AdminSellerPayoutsController {
  constructor(private readonly payouts: SellerPayoutService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions(Permission.PAYOUT_SELLER)
  @ApiOperation({
    summary: 'Create shop reconciliation slip from PENDING_RECONCILE settlements',
  })
  create(@CurrentUser() actor: AuthUser, @Body() dto: CreateSellerPayoutDto) {
    return this.payouts.create(actor, dto);
  }

  @Get()
  @RequirePermissions(Permission.PAYOUT_SELLER)
  @ScopedAdminRoute()
  @ApiOperation({ summary: 'List shop reconciliations' })
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: ListSellerPayoutsQueryDto,
  ) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.payouts.list(actor, {
      ...pagination,
      shopId: query.shopId,
      status: query.status,
    });
  }

  @Get(':payoutId')
  @RequirePermissions(Permission.PAYOUT_SELLER)
  @ScopedAdminRoute()
  @ApiOperation({ summary: 'Get shop reconciliation detail' })
  get(
    @CurrentUser() actor: AuthUser,
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
  ) {
    return this.payouts.get(actor, payoutId);
  }

  @Post(':payoutId/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PAYOUT_SELLER)
  @ApprovalAction()
  @ApiOperation({ summary: 'Approve shop reconciliation → COMPLETED (accounting only, no wallet credit)' })
  approve(
    @CurrentUser() actor: AuthUser,
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
  ) {
    return this.payouts.approve(actor, payoutId);
  }

  @Post(':payoutId/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PAYOUT_SELLER)
  @ApprovalAction()
  @ApiOperation({ summary: 'Reject shop reconciliation and release settlements' })
  reject(
    @CurrentUser() actor: AuthUser,
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
    @Body() dto: RejectSellerPayoutDto,
  ) {
    return this.payouts.reject(actor, payoutId, dto.reason);
  }
}
