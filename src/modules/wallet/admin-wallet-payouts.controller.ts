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
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../common/constants/permissions';
import { PayoutRequestStatus } from '../../common/constants/wallet.constants';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Idempotent } from '../../common/decorators/idempotent.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { ApprovalAction } from '../../common/decorators/approval-action.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { normalizePagination } from '../../common/pagination';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import {
  ListWalletPayoutsQueryDto,
  RejectWalletPayoutDto,
} from './dto/wallet.dto';
import { WalletPayoutService } from './wallet-payout.service';

@ApiTags('AdminWalletPayouts')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/wallet/payouts')
export class AdminWalletPayoutsController {
  constructor(private readonly payouts: WalletPayoutService) {}

  @Get()
  @RequirePermissions(Permission.APPROVE_PAYOUT)
  @ApiOperation({ summary: 'List personal wallet payout requests' })
  async list(@Query() query: ListWalletPayoutsQueryDto) {
    const pagination = normalizePagination(query.page, query.pageSize);
    const data = await this.payouts.listAdmin({
      ...pagination,
      status: query.status as PayoutRequestStatus | undefined,
      userId: query.userId,
      q: query.q,
    });
    return { message: 'OK', data };
  }

  @Get(':payoutId')
  @RequirePermissions(Permission.APPROVE_PAYOUT)
  @ApiOperation({ summary: 'Get wallet payout request detail' })
  async getOne(@Param('payoutId', ParseUUIDPipe) payoutId: string) {
    const data = await this.payouts.getAdmin(payoutId);
    return { message: 'OK', data };
  }

  @Post(':payoutId/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.APPROVE_PAYOUT)
  @ApprovalAction()
  @ApiOperation({ summary: 'Approve wallet payout request' })
  approve(
    @CurrentUser() actor: AuthUser,
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
  ) {
    return this.payouts.approve(actor, payoutId);
  }

  @Post(':payoutId/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.APPROVE_PAYOUT)
  @ApprovalAction()
  @ApiOperation({ summary: 'Reject wallet payout and release frozen balance' })
  reject(
    @CurrentUser() actor: AuthUser,
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
    @Body() dto: RejectWalletPayoutDto,
  ) {
    return this.payouts.reject(actor, payoutId, dto.reason);
  }

  @Post(':payoutId/process')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  @RequirePermissions(Permission.PROCESS_PAYOUT)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'Client UUID for this process attempt. Retry same key → replay; different payout → new key.',
  })
  @ApiOperation({
    summary: 'Process approved payout via bank stub (idempotent)',
  })
  process(
    @CurrentUser() actor: AuthUser,
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
  ) {
    return this.payouts.process(actor, payoutId);
  }
}
