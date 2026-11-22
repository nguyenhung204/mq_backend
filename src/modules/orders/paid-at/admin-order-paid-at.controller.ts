import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../../common/constants/permissions';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { Idempotent } from '../../../common/decorators/idempotent.decorator';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { EditPaidAtDto } from './dto/edit-paid-at.dto';
import { OrderPaidAtService } from './order-paid-at.service';

/**
 * C1-9: edit the payment date of an order.
 * Write: CONFIG_SYS without @ApprovalAction, so only SUPER_ADMIN (ALL scope); an APPROVE-scope
 * role is refused on a mutating route (same gate as PUT /admin/settings/:key).
 * Read of the history: CONFIG_SYS (ADMIN may read).
 */
@ApiTags('AdminOrders')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/orders')
export class AdminOrderPaidAtController {
  constructor(private readonly paidAt: OrderPaidAtService) {}

  @Patch(':orderId/paid-at')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  @RequirePermissions(Permission.CONFIG_SYS)
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Client UUID for this write.' })
  @ApiOperation({
    summary:
      'SUPER_ADMIN: change orders.paid_at (reason required, audited, appended to the paid-at history). Does NOT change sales_eligible_at, commissions or wallets. Refused (409 DIVIDEND_QUARTER_LOCKED) when it would move the order across a locked dividend quarter.',
  })
  async edit(
    @CurrentUser() actor: AuthUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: EditPaidAtDto,
  ) {
    const data = await this.paidAt.edit(actor, orderId, dto.paidAt, dto.reason);
    return { message: data.changed ? 'Payment date updated' : 'Payment date unchanged', data };
  }

  @Get(':orderId/paid-at-history')
  @RequirePermissions(Permission.CONFIG_SYS)
  @ApiOperation({ summary: 'Payment date edit history of an order (newest first)' })
  async history(@Param('orderId', ParseUUIDPipe) orderId: string) {
    return { message: 'OK', data: { items: await this.paidAt.history(orderId) } };
  }
}
