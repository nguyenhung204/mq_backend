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
import { ScopedAdminRoute } from '../../../common/decorators/approval-action.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { UserRole } from '../../../common/constants/user-role';
import { RmaRefundAmountInvalidException } from '../../../common/errors/domain.exceptions';
import { normalizePagination } from '../../../common/pagination';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { ListRmaQueryDto } from '../dto/list-rma-query.dto';
import {
  ApproveRmaDto,
  MarkRefundedDto,
  OpenDisputeDto,
  RejectRmaDto,
  ResolveDisputeDto,
} from '../dto/review-rma.dto';
import { RmaService } from './rma.service';

@ApiTags('RmaAdmin')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@ScopedAdminRoute()
@Controller('admin/rma')
export class AdminRmaController {
  constructor(private readonly rmaService: RmaService) {}

  @Get()
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({ summary: 'Admin/CS RMA inbox (optional escalated filter)' })
  list(@CurrentUser() user: AuthUser, @Query() query: ListRmaQueryDto) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.rmaService.listAdmin(user.roles, {
      status: query.status,
      escalated: query.escalated,
      ...pagination,
    });
  }

  @Get(':rmaId')
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({ summary: 'Admin RMA detail' })
  getById(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
  ) {
    return this.rmaService.getAdminById(user.roles, rmaId);
  }

  @Post(':rmaId/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({ summary: 'Admin override approve REQUESTED RMA; optional partial refundAmount (<= remaining)' })
  async approve(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: ApproveRmaDto,
  ) {
    // C1-3 (narrowed after review): the seller route may send refundAmount for the seller's own shop;
    // on THIS route (ALL-scope roles incl. CS / WAREHOUSE, any shop) only ADMIN / SUPER_ADMIN may,
    // because the amount decides how much commission of third parties is clawed back.
    if (
      dto.refundAmount !== undefined &&
      !user.roles.some((r) => r === UserRole.ADMIN || r === UserRole.SUPER_ADMIN)
    ) {
      throw new RmaRefundAmountInvalidException(
        'Only ADMIN / SUPER_ADMIN may set a partial refundAmount on the admin route',
      );
    }
    return this.rmaService.approve(
      user.id,
      user.roles,
      rmaId,
      dto.note,
      dto.refundAmount,
    );
  }

  @Post(':rmaId/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({ summary: 'Admin override reject REQUESTED RMA' })
  reject(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: RejectRmaDto,
  ) {
    return this.rmaService.reject(user.id, user.roles, rmaId, dto.note);
  }

  @Post(':rmaId/resolve-dispute')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({
    summary:
      'Resolve DISPUTED → REFUND_PENDING (side buyer) or GOODS_RETURN_PENDING (uphold reject; CLOSED = legacy alias)',
  })
  resolveDispute(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: ResolveDisputeDto,
  ) {
    return this.rmaService.resolveDispute(
      user.id,
      user.roles,
      rmaId,
      dto.decision,
      dto.note,
    );
  }

  @Post(':rmaId/reopen-dispute')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({
    summary:
      'Reopen dispute from RETURN_REJECTED or CLOSED (after inspection reject)',
  })
  reopenDispute(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: OpenDisputeDto,
  ) {
    return this.rmaService.reopenDispute(
      user.id,
      user.roles,
      rmaId,
      dto.reason,
    );
  }

  @Post(':rmaId/force-receive')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA, Permission.FORCE_ORDER_PAYMENT)
  @ApiOperation({
    summary: 'Force RETURN_RECEIVED after SLA escalate (seller delayed)',
  })
  forceReceive(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: MarkRefundedDto,
  ) {
    return this.rmaService.markReturnReceived(
      user.id,
      user.roles,
      rmaId,
      dto.note,
      { force: true },
    );
  }

  @Post(':rmaId/force-accept-return')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA, Permission.FORCE_ORDER_PAYMENT)
  @ApiOperation({
    summary: 'Force accept return → REFUND_PENDING after SLA escalate',
  })
  forceAcceptReturn(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: MarkRefundedDto,
  ) {
    return this.rmaService.acceptReturn(user.id, user.roles, rmaId, dto.note, {
      force: true,
    });
  }

  @Post(':rmaId/force-refund-sent')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA, Permission.FORCE_ORDER_PAYMENT)
  @ApiOperation({ summary: 'Force REFUND_SENT after SLA escalate' })
  forceRefundSent(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: MarkRefundedDto,
  ) {
    return this.rmaService.markRefundSent(user.id, user.roles, rmaId, dto.note, {
      force: true,
    });
  }

  @Post(':rmaId/force-close-goods-returned')
  @HttpCode(HttpStatus.OK)
  // A3: platform escalation only (ADMIN/SUPER_ADMIN) - WAREHOUSE/CS lack FORCE_ORDER_PAYMENT.
  @RequirePermissions(Permission.PROCESS_RMA, Permission.FORCE_ORDER_PAYMENT)
  @ApiOperation({
    summary:
      'Force CLOSE goods-return path + order DELIVERED (escalate; audit note required)',
  })
  forceCloseGoodsReturned(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: MarkRefundedDto,
  ) {
    return this.rmaService.forceCloseGoodsReturned(
      user.id,
      user.roles,
      rmaId,
      dto.note,
    );
  }

  @Post(':rmaId/force-complete')
  @HttpCode(HttpStatus.OK)
  // A3: platform escalation only (ADMIN/SUPER_ADMIN) - WAREHOUSE/CS lack FORCE_ORDER_PAYMENT.
  @RequirePermissions(Permission.PROCESS_RMA, Permission.FORCE_ORDER_PAYMENT)
  @ApiOperation({
    summary: 'Force COMPLETED + order REFUNDED (escalate / stuck money path)',
  })
  forceComplete(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: MarkRefundedDto,
  ) {
    return this.rmaService.forceComplete(user.id, user.roles, rmaId, dto.note);
  }

  @Post(':rmaId/force-close-abandoned')
  @HttpCode(HttpStatus.OK)
  // A3: platform escalation only (ADMIN/SUPER_ADMIN) - WAREHOUSE/CS lack FORCE_ORDER_PAYMENT.
  @RequirePermissions(Permission.PROCESS_RMA, Permission.FORCE_ORDER_PAYMENT)
  @ApiOperation({
    summary: 'Close APPROVED RMA when buyer never shipped (after escalate)',
  })
  forceCloseAbandoned(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: MarkRefundedDto,
  ) {
    return this.rmaService.forceCloseAbandoned(
      user.id,
      user.roles,
      rmaId,
      dto.note,
    );
  }

  /** @deprecated Prefer force-complete — kept for Acc UI compatibility */
  @Post(':rmaId/mark-refunded')
  @HttpCode(HttpStatus.OK)
  // A3: platform escalation only (ADMIN/SUPER_ADMIN) - WAREHOUSE/CS lack FORCE_ORDER_PAYMENT.
  @RequirePermissions(Permission.PROCESS_RMA, Permission.FORCE_ORDER_PAYMENT)
  @ApiOperation({
    summary: 'Legacy alias → force-complete',
  })
  markRefunded(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: MarkRefundedDto,
  ) {
    return this.rmaService.forceComplete(user.id, user.roles, rmaId, dto.note);
  }
}
