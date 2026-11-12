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
import { ApprovalAction } from '../../../common/decorators/approval-action.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { normalizePagination } from '../../../common/pagination';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { AdminProductsService } from './admin-products.service';
import { AdminListProductsQueryDto } from '../dto/admin-list-products-query.dto';
import { RejectProductDto } from '../dto/reject-product.dto';

@ApiTags('ProductAdmin')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/products')
export class AdminProductsController {
  constructor(private readonly adminProductsService: AdminProductsService) {}

  @Get()
  @RequirePermissions(Permission.APPROVE_PRODUCT)
  @ApiOperation({ summary: 'Admin product review queue (paginated)' })
  list(@Query() query: AdminListProductsQueryDto) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.adminProductsService.list({
      status: query.status,
      ...pagination,
    });
  }

  @Post(':productId/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.APPROVE_PRODUCT)
  @ApprovalAction()
  @ApiOperation({ summary: 'Approve PENDING product → ACTIVE' })
  approve(
    @CurrentUser() actor: AuthUser,
    @Param('productId', ParseUUIDPipe) productId: string,
  ) {
    return this.adminProductsService.approve(actor.id, productId);
  }

  @Post(':productId/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.APPROVE_PRODUCT)
  @ApprovalAction()
  @ApiOperation({ summary: 'Reject PENDING product with reason' })
  reject(
    @CurrentUser() actor: AuthUser,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: RejectProductDto,
  ) {
    return this.adminProductsService.reject(actor.id, productId, dto.reason);
  }

  @Post(':productId/hide')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.APPROVE_PRODUCT)
  @ApiOperation({ summary: 'Admin hide product → HIDDEN' })
  hide(
    @CurrentUser() actor: AuthUser,
    @Param('productId', ParseUUIDPipe) productId: string,
  ) {
    return this.adminProductsService.hide(actor.id, productId);
  }

  @Post(':productId/unhide')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.APPROVE_PRODUCT)
  @ApiOperation({ summary: 'Admin unhide HIDDEN product → PENDING' })
  unhide(
    @CurrentUser() actor: AuthUser,
    @Param('productId', ParseUUIDPipe) productId: string,
  ) {
    return this.adminProductsService.unhide(actor.id, productId);
  }
}
