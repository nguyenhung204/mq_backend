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
import {
  ApiCookieAuth,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Permission } from '../../../common/constants/permissions';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { Idempotent } from '../../../common/decorators/idempotent.decorator';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { normalizePagination } from '../../../common/pagination';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import {
  ConfirmRefundDto,
  DisputeRefundDto,
  ListOwnRefundCasesQueryDto,
  MarkRefundPaidDto,
} from './dto/refund-case.dto';
import { RefundCasesService } from './refund-cases.service';

/**
 * C2: the buyer's and the seller's own refund cases. The seller transfers the refund outside the
 * system and marks it paid; the buyer confirms receipt or disputes. A case that is not yours is a 404.
 */
@ApiTags('RefundCases')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions(Permission.RESPOND_REFUND_CASE)
@Controller('refund-cases')
export class RefundCasesController {
  constructor(private readonly cases: RefundCasesService) {}

  @Get('as-buyer')
  @ApiOperation({ summary: 'My refunds as a buyer (newest first)' })
  asBuyer(
    @CurrentUser() user: AuthUser,
    @Query() q: ListOwnRefundCasesQueryDto,
  ) {
    return this.cases.listOwn(user, 'buyer', {
      ...normalizePagination(q.page, q.pageSize),
      status: q.status,
    });
  }

  @Get('as-seller')
  @ApiOperation({ summary: 'Refunds my shops owe (newest first)' })
  asSeller(
    @CurrentUser() user: AuthUser,
    @Query() q: ListOwnRefundCasesQueryDto,
  ) {
    return this.cases.listOwn(user, 'seller', {
      ...normalizePagination(q.page, q.pageSize),
      status: q.status,
    });
  }

  @Get(':id')
  @ApiOperation({
    summary:
      'Refund case detail with its event history (buyer or shop owner only)',
  })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.cases.getOwn(user, id);
  }

  @Post(':id/mark-paid')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary:
      'Seller (shop owner): I transferred the refund outside the system. Repeating is a no-op.',
  })
  markPaid(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MarkRefundPaidDto,
  ) {
    return this.cases.markPaid(user, id, dto);
  }

  @Post(':id/confirm')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary:
      'Buyer: I received the refund. Closes the case. Repeating is a no-op.',
  })
  confirm(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConfirmRefundDto,
  ) {
    return this.cases.confirm(user, id, dto);
  }

  @Post(':id/dispute')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary:
      'Buyer: the seller says it paid but I did not receive it (note required). Notifies platform admins.',
  })
  dispute(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DisputeRefundDto,
  ) {
    return this.cases.dispute(user, id, dto);
  }
}
