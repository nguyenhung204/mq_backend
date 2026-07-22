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
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { normalizePagination } from '../../common/pagination';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { CheckoutService } from './checkout.service';
import { CheckoutDto } from './dto/checkout.dto';
import { ListOrdersQueryDto } from './dto/list-orders-query.dto';
import { OrdersService } from './orders.service';

@ApiTags('Orders')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('orders')
export class OrdersController {
  constructor(
    private readonly checkoutService: CheckoutService,
    private readonly ordersService: OrdersService,
  ) {}

  @Post('checkout')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions(Permission.CREATE_ORDER)
  @ApiOperation({
    summary:
      'Place order (single shop) — reserve stock; COD→PENDING, MOCK→PAID',
  })
  checkout(@CurrentUser() user: AuthUser, @Body() dto: CheckoutDto) {
    return this.checkoutService.checkout(user.id, user.roles, {
      items: dto.items,
      shippingAddress: dto.shippingAddress,
      paymentMethod: dto.paymentMethod,
      note: dto.note,
    });
  }

  @Get()
  @RequirePermissions(Permission.VIEW_ORDER)
  @ApiOperation({
    summary: 'List orders (buyer SELF / seller SHOP / admin ALL)',
  })
  list(@CurrentUser() user: AuthUser, @Query() query: ListOrdersQueryDto) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.ordersService.list(user.id, user.roles, {
      status: query.status,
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
}
