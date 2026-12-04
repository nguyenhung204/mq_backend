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
  UploadedFiles,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Idempotent } from '../../common/decorators/idempotent.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { ScopedAdminRoute } from '../../common/decorators/approval-action.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { normalizePagination } from '../../common/pagination';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { CheckoutService } from './checkout/checkout.service';
import { ManualOrderService } from './checkout/manual-order.service';
import { ManualOrderBuyerQueryDto, ManualOrderDateDto, ManualOrderDto } from './dto/manual-order.dto';
import { PaymentProofUpload } from './payment/payment-proof-upload.decorator';
import {
  AdminCheckoutDto,
  AdminShippingQuoteDto,
} from './dto/admin-checkout.dto';
import { AdminListOrdersQueryDto } from './dto/admin-list-orders-query.dto';
import { ListRefundObligationsQueryDto } from './dto/list-refund-obligations-query.dto';
import { OrderRefundObligationsService } from './cancel/order-refund-obligations.service';
import { CancelOrderDto } from './dto/cancel-order.dto';
import { ForcePaidDto, RejectPaymentDto } from './dto/off-platform-payment.dto';
import { OrderCancelService } from './cancel/order-cancel.service';
import { OrderFulfillmentComplaintsService } from './fulfillment/order-fulfillment-complaints.service';
import { OffPlatformPaymentService } from './payment/off-platform-payment.service';
import { OrdersService } from './orders.service';

@ApiTags('OrderAdmin')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@ScopedAdminRoute()
@Controller('admin/orders')
export class AdminOrdersController {
  constructor(
    private readonly orderCancelService: OrderCancelService,
    private readonly checkoutService: CheckoutService,
    private readonly ordersService: OrdersService,
    private readonly offPlatformPayment: OffPlatformPaymentService,
    private readonly fulfillmentComplaints: OrderFulfillmentComplaintsService,
    private readonly refundObligations: OrderRefundObligationsService,
    private readonly manualOrders: ManualOrderService,
  ) {}

  @Get('manual/buyer')
  @RequirePermissions(Permission.CREATE_ORDER)
  @ApiOperation({ summary: 'Manual order: find the buyer by account ID or email (Admin / Super Admin)' })
  findManualOrderBuyer(@CurrentUser() user: AuthUser, @Query() query: ManualOrderBuyerQueryDto) {
    return this.manualOrders.findBuyer(user.roles, query.q);
  }

  @Post('manual/check-date')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.CREATE_ORDER)
  @ApiOperation({ summary: 'Manual order: is the completion date in the future or in a closed / locked period' })
  checkManualOrderDate(@CurrentUser() user: AuthUser, @Body() dto: ManualOrderDateDto) {
    return this.manualOrders.checkDate(user.roles, dto.completionDate);
  }

  @Post('manual')
  @HttpCode(HttpStatus.CREATED)
  @Idempotent()
  @RequirePermissions(Permission.CREATE_ORDER)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Create a manual order for a buyer (Admin / Super Admin); starts PENDING' })
  createManualOrder(@CurrentUser() user: AuthUser, @Body() dto: ManualOrderDto) {
    return this.checkoutService.createManualOrder(user.id, user.roles, dto);
  }

  @Post(':orderId/payment-proof')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.FORCE_ORDER_PAYMENT)
  @PaymentProofUpload()
  @ApiOperation({ summary: 'Attach an optional payment proof to a manual order' })
  uploadManualOrderProof(
    @CurrentUser() user: AuthUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @UploadedFiles() files: Express.Multer.File[],
  ) {
    return this.offPlatformPayment.adminUploadPaymentProof(user, orderId, files?.[0]);
  }

  @Get()
  @RequirePermissions(Permission.VIEW_ORDER)
  @ApiOperation({
    summary: 'Admin/CS list orders cross-shop (optional status + shopId)',
  })
  list(@CurrentUser() user: AuthUser, @Query() query: AdminListOrdersQueryDto) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.ordersService.listAdmin(user.id, user.roles, {
      status: query.status,
      shopId: query.shopId,
      paymentEscalated: query.paymentEscalated,
      manual: query.manual,
      ...pagination,
    });
  }

  /**
   * M9 follow-up list (read only). Declared before any ':orderId' route.
   * Finance staff only: APPROVE_PAYOUT is ACCOUNTANT/ADMIN (view) and
   * SUPER_ADMIN, never SELLER/CS/WAREHOUSE/BUYER. No mutation here: marking
   * an obligation refunded awaits the client's decision.
   */
  @Get('refund-obligations')
  @RequirePermissions(Permission.APPROVE_PAYOUT)
  @ApiOperation({ summary: 'List refund obligations (cancelled paid orders), read only' })
  listRefundObligations(
    @CurrentUser() user: AuthUser,
    @Query() query: ListRefundObligationsQueryDto,
  ) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.refundObligations.list(user, {
      ...pagination,
      status: query.status,
    });
  }

  @Get('refund-obligations/:id')
  @RequirePermissions(Permission.APPROVE_PAYOUT)
  @ApiOperation({ summary: 'Refund obligation detail, read only' })
  getRefundObligation(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.refundObligations.getById(user, id);
  }

  @Get('fulfillment-complaints')
  @RequirePermissions(Permission.VIEW_ORDER)
  @ApiOperation({ summary: 'Admin/CS list open fulfillment complaints' })
  listFulfillmentComplaints(@CurrentUser() user: AuthUser) {
    return this.fulfillmentComplaints.listOpen(user.id, user.roles);
  }

  @Post('shipping-quote')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.CREATE_ORDER)
  @ApiOperation({
    summary:
      'Admin preview shipping fee for a buyer cart (own-shop rules on that buyer)',
  })
  shippingQuote(
    @CurrentUser() user: AuthUser,
    @Body() dto: AdminShippingQuoteDto,
  ) {
    return this.checkoutService.quoteShippingAsAdmin(
      user.id,
      user.roles,
      dto.buyerId,
      {
        items: dto.items,
        shippingAddress: dto.shippingAddress,
      },
    );
  }

  @Post('checkout')
  @HttpCode(HttpStatus.CREATED)
  @Idempotent()
  @RequirePermissions(Permission.CREATE_ORDER)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'Client UUID for this admin place-order attempt. Retry with the same key+body to replay; new cart → new key.',
  })
  @ApiOperation({
    summary:
      'Admin create order on behalf of buyer — order.buyerId = target customer',
  })
  checkout(@CurrentUser() user: AuthUser, @Body() dto: AdminCheckoutDto) {
    return this.checkoutService.checkoutAsAdmin(
      user.id,
      user.roles,
      dto.buyerId,
      {
        items: dto.items,
        shippingAddress: dto.shippingAddress,
        paymentMethod: dto.paymentMethod,
        note: dto.note,
        displayCurrency: dto.displayCurrency,
        fxAsOf: dto.fxAsOf,
        regionCode: dto.regionCode,
      },
    );
  }

  @Post(':orderId/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.CANCEL_ORDER)
  @ApiOperation({
    summary:
      'Admin/CS cancel order — release reserved stock; notify buyer (in-app + email)',
  })
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: CancelOrderDto,
  ) {
    return this.orderCancelService.cancelAsAdmin(
      user.id,
      user.roles,
      orderId,
      dto.reason,
    );
  }

  @Post(':orderId/payment/force-paid')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.FORCE_ORDER_PAYMENT)
  @ApiOperation({
    summary:
      'Admin force-confirm off-platform payment (requires proof, except on a manual order) → PAID',
  })
  forcePaid(
    @CurrentUser() user: AuthUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: ForcePaidDto,
  ) {
    return this.offPlatformPayment.adminForcePaid(user, orderId, dto.note);
  }

  @Post(':orderId/payment/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.FORCE_ORDER_PAYMENT)
  @ApiOperation({
    summary: 'Admin reject payment proof — order stays PENDING',
  })
  rejectPayment(
    @CurrentUser() user: AuthUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: RejectPaymentDto,
  ) {
    return this.offPlatformPayment.adminRejectPaid(user, orderId, dto.reason);
  }
}
