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
import { ApprovalAction } from '../../common/decorators/approval-action.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { normalizePagination } from '../../common/pagination';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { AdminShopsService } from './admin-shops.service';
import { AdminListShopsQueryDto } from './dto/admin-list-shops-query.dto';
import { RejectShopDto } from './dto/reject-shop.dto';
import { ViolationLockDto } from './dto/violation-lock.dto';

@ApiTags('ShopAdmin')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/shops')
export class AdminShopsController {
  constructor(private readonly adminShopsService: AdminShopsService) {}

  @Get()
  @ApiOperation({
    summary:
      'List shops (Admin review via APPROVE_SELLER; Accountant payout picker via PAYOUT_SELLER ALL/APPROVE)',
  })
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: AdminListShopsQueryDto,
  ) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.adminShopsService.list(actor, {
      status: query.status,
      ...pagination,
    });
  }

  @Get(':shopId')
  @ApiOperation({
    summary:
      'Shop detail (Admin review or Accountant payout — same read gate as list)',
  })
  getById(
    @CurrentUser() actor: AuthUser,
    @Param('shopId', ParseUUIDPipe) shopId: string,
  ) {
    return this.adminShopsService.getById(actor, shopId);
  }

  @Post(':shopId/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.APPROVE_SELLER)
  @ApprovalAction()
  @ApiOperation({ summary: 'Approve PENDING shop — APPROVED + grant SELLER' })
  approve(
    @CurrentUser() actor: AuthUser,
    @Param('shopId', ParseUUIDPipe) shopId: string,
  ) {
    return this.adminShopsService.approve(actor.id, shopId);
  }

  @Post(':shopId/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.APPROVE_SELLER)
  @ApprovalAction()
  @ApiOperation({ summary: 'Reject PENDING shop with mandatory reason' })
  reject(
    @CurrentUser() actor: AuthUser,
    @Param('shopId', ParseUUIDPipe) shopId: string,
    @Body() dto: RejectShopDto,
  ) {
    return this.adminShopsService.reject(actor.id, shopId, dto.reason);
  }

  @Post(':shopId/violation-lock')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.SUSPEND_SHOP)
  @ApiOperation({ summary: 'Violation lock on APPROVED shop' })
  violationLock(
    @CurrentUser() actor: AuthUser,
    @Param('shopId', ParseUUIDPipe) shopId: string,
    @Body() dto: ViolationLockDto,
  ) {
    return this.adminShopsService.violationLock(actor.id, shopId, dto.reason);
  }

  @Post(':shopId/violation-unlock')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.SUSPEND_SHOP)
  @ApiOperation({
    summary:
      'Unlock violation-suspended shop — clear flags and restore APPROVED',
  })
  violationUnlock(
    @CurrentUser() actor: AuthUser,
    @Param('shopId', ParseUUIDPipe) shopId: string,
  ) {
    return this.adminShopsService.violationUnlock(actor.id, shopId);
  }
}
