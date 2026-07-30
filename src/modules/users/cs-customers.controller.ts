import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { CsCustomersService } from './cs-customers.service';
import { CsSearchCustomersQueryDto } from './dto/cs-customers-query.dto';

@ApiTags('CSCustomers')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('cs/customers')
export class CsCustomersController {
  constructor(private readonly csCustomersService: CsCustomersService) {}

  @Get()
  @RequirePermissions(Permission.VIEW_CUST_DATA)
  @ApiOperation({
    summary:
      'Search customers by email or name (CS, Accountant, Admin, Super Admin)',
  })
  search(
    @CurrentUser() actor: AuthUser,
    @Query() query: CsSearchCustomersQueryDto,
  ) {
    return this.csCustomersService.search(actor.roles, query);
  }

  @Get(':userId')
  @RequirePermissions(Permission.VIEW_CUST_DATA)
  @ApiOperation({
    summary: 'Get customer detail: profile + recent orders + RMA summary',
  })
  getDetail(
    @CurrentUser() actor: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.csCustomersService.getDetail(actor.roles, userId);
  }

  @Get(':userId/orders')
  @RequirePermissions(Permission.VIEW_CUST_DATA)
  @ApiOperation({ summary: 'Get customer order history (paginated)' })
  getOrders(
    @CurrentUser() actor: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.csCustomersService.getOrders(actor.roles, userId, {
      page: page ? Number(page) : 1,
      pageSize: pageSize ? Number(pageSize) : 20,
    });
  }
}
