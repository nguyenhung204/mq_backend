import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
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
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { normalizePagination } from '../../common/pagination';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { CheckoutService } from './checkout/checkout.service';
import { CheckoutDto } from './dto/checkout.dto';
import { CancelOrderDto } from './dto/cancel-order.dto';
import { CreateRmaDto } from './dto/create-rma.dto';
import { CreateFulfillmentComplaintDto } from './dto/fulfillment-complaint.dto';
import { ListOrdersQueryDto } from './dto/list-orders-query.dto';
import { RejectPaymentDto, DisputePaymentDto } from './dto/off-platform-payment.dto';
import { ShippingQuoteDto } from './dto/shipping-quote.dto';
import { UpdateOrderStatusDto } from './dto/update-order-status.dto';
import { OrderCancelService } from './cancel/order-cancel.service';
import { OrderFulfillmentComplaintsService } from './fulfillment/order-fulfillment-complaints.service';
import { OffPlatformPaymentService } from './payment/off-platform-payment.service';
import { PaymentProofUpload } from './payment/payment-proof-upload.decorator';
import { OrderStatusService } from './status/order-status.service';
import { OrdersService } from './orders.service';
import { RmaService } from './rma/rma.service';

@ApiTags('Orders')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('orders')
export class OrdersController {
  constructor(
    private readonly checkoutService: CheckoutService,
    private readonly ordersService: OrdersService,
    private readonly orderStatusService: OrderStatusService,
    private readonly orderCancelService: OrderCancelService,
    private readonly rmaService: RmaService,
    private readonly offPlatformPayment: OffPlatformPaymentService,
    private readonly fulfillmentComplaints: OrderFulfillmentComplaintsService,
  ) {}

  @Post('shipping-quote')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.CREATE_ORDER)
  @ApiOperation({
    summary:
      'Preview shipping fee (no order) — same single-shop cart rules as checkout',
  })
  shippingQuote(
    @CurrentUser() user: AuthUser,
    @Body() dto: ShippingQuoteDto,
  ) {
    return this.checkoutService.quoteShipping(user.id, user.roles, {
      items: dto.items,
      shippingAddress: dto.shippingAddress,
    });
  }

  @Post('checkout')
  @HttpCode(HttpStatus.CREATED)
  @Idempotent()
  @RequirePermissions(Permission.CREATE_ORDER)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'Client UUID for this place-order attempt. Retry with the same key+body to replay; new cart → new key.',
  })
  @ApiOperation({
    summary:
      'Place order (single shop) — reserve stock; OFF_PLATFORM/COD→PENDING, MOCK→PAID',
  })
  checkout(@CurrentUser() user: AuthUser, @Body() dto: CheckoutDto) {
    return this.checkoutService.checkout(user.id, user.roles, {
      items: dto.items,
      shippingAddress: dto.shippingAddress,
      paymentMethod: dto.paymentMethod,
      note: dto.note,
      displayCurrency: dto.displayCurrency,
      fxAsOf: dto.fxAsOf,
      regionCode: dto.regionCode,
    });
  }

  @Get()
  @RequirePermissions(Permission.VIEW_ORDER)
  @ApiOperation({
    summary:
      'List orders — view=buyer (purchases) | view=shop (seller inbox); default = highest scope',
  })
  list(@CurrentUser() user: AuthUser, @Query() query: ListOrdersQueryDto) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.ordersService.list(user.id, user.roles, {
      status: query.status,
      view: query.view,
      ...pagination,
    });
  }

  @Get(':orderId')
  @RequirePermissions(Permission.VIEW_ORDER)
  @ApiOperation({ summary: 'Get order detail with items and history' })
  getById(
    @CurrentUser() user: AuthUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.ordersService.getById(user.id, user.roles, orderId);
  }

  @Patch(':orderId/status')
  @RequirePermissions(Permission.UPDATE_ORDER)
  @ApiOperation({
    summary:
      'Seller/staff shipping progress — CONFIRMED→PACKED→SHIPPED→DELIVERED (settlement on deliver)',
  })
  updateStatus(
    @CurrentUser() user: AuthUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: UpdateOrderStatusDto,
  ) {
    return this.orderStatusService.updateStatus(
      user.id,
      user.roles,
      orderId,
      dto.status,
      dto.note,
    );
  }

  @Post(':orderId/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.CANCEL_ORDER)
  @ApiOperation({
    summary:
      'Cancel order (buyer/seller) — release reserved→available; seller cancel emails buyer',
  })
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: CancelOrderDto,
  ) {
    return this.orderCancelService.cancelAsActor(
      user.id,
      user.roles,
      orderId,
      dto.reason,
    );
  }

  @Post(':orderId/rma')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({
    summary:
      'Buyer create RMA (DELIVERED within 7 days) — evidence via POST /rma/:id/evidence',
  })
  createRma(
    @CurrentUser() user: AuthUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: CreateRmaDto,
  ) {
    return this.rmaService.create(user.id, user.roles, orderId, {
      reason: dto.reason,
      bankInfo: dto.bankInfo,
    });
  }

  @Post(':orderId/payment-proof')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.CREATE_ORDER)
  @PaymentProofUpload()
  @ApiOperation({
    summary:
      'Buyer upload off-platform payment proof (PENDING OFF_PLATFORM/COD)',
  })
  uploadPaymentProof(
    @CurrentUser() user: AuthUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @UploadedFiles() files: Express.Multer.File[],
  ) {
    return this.offPlatformPayment.uploadPaymentProof(
      user.id,
      orderId,
      files?.[0],
    );
  }

  @Post(':orderId/payment/confirm')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.CONFIRM_ORDER_PAYMENT)
  @ApiOperation({
    summary: 'Seller confirm off-platform payment (requires proof) → PAID',
  })
  confirmPayment(
    @CurrentUser() user: AuthUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.offPlatformPayment.sellerConfirmPaid(user, orderId);
  }

  @Post(':orderId/payment/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.CONFIRM_ORDER_PAYMENT)
  @ApiOperation({
    summary: 'Seller reject payment proof — order stays PENDING',
  })
  rejectPayment(
    @CurrentUser() user: AuthUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: RejectPaymentDto,
  ) {
    return this.offPlatformPayment.sellerRejectPaid(user, orderId, dto.reason);
  }

  @Post(':orderId/payment-dispute')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.VIEW_ORDER)
  @ApiOperation({
    summary:
      'Buyer dispute a seller-rejected payment proof — escalate to Admin/CS',
  })
  disputePayment(
    @CurrentUser() user: AuthUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: DisputePaymentDto,
  ) {
    return this.offPlatformPayment.buyerDisputePayment(
      user.id,
      orderId,
      dto.reason,
    );
  }

  @Post(':orderId/fulfillment-complaint')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions(Permission.VIEW_ORDER)
  @ApiOperation({
    summary: 'Buyer report paid order with no shipping progress',
  })
  createFulfillmentComplaint(
    @CurrentUser() user: AuthUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: CreateFulfillmentComplaintDto,
  ) {
    return this.fulfillmentComplaints.createBuyerComplaint(
      user.id,
      user.roles,
      orderId,
      dto.reason,
    );
  }
}
