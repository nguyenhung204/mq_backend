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
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../../common/constants/permissions';
import { PromotionStatus } from '../../../common/constants/promotion-status';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { ApprovalAction, ScopedAdminRoute } from '../../../common/decorators/approval-action.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { normalizePagination } from '../../../common/pagination';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import {
  CreatePromotionDto,
  ListPromotionsQueryDto,
  RejectPromotionDto,
  UpdatePromotionDto,
} from '../dto/promotion.dto';
import { PromotionsService } from './promotions.service';

@ApiTags('AdminPromotions')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/promotions')
export class AdminPromotionsController {
  constructor(private readonly promotionsService: PromotionsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions(Permission.MANAGE_PROMO)
  @ScopedAdminRoute()
  @ApiOperation({
    summary:
      'Admin create promotion (ACTIVE). scopeType PLATFORM or TARGETED (SKU/category required)',
  })
  create(@CurrentUser() actor: AuthUser, @Body() dto: CreatePromotionDto) {
    return this.promotionsService.createAdmin(actor, dto);
  }

  @Get()
  @RequirePermissions(Permission.APPROVE_PROMO)
  @ApiOperation({ summary: 'Admin list promotions (filter by status)' })
  list(@Query() query: ListPromotionsQueryDto) {
    const pagination = normalizePagination(query.page, query.pageSize);
    const status = this.parseStatus(query.status);
    return this.promotionsService.listAdmin({ ...pagination, status });
  }

  @Get(':promotionId')
  @RequirePermissions(Permission.APPROVE_PROMO)
  @ApiOperation({ summary: 'Admin get promotion detail' })
  get(@Param('promotionId', ParseUUIDPipe) promotionId: string) {
    return this.promotionsService.getAdmin(promotionId);
  }

  @Patch(':promotionId')
  @RequirePermissions(Permission.MANAGE_PROMO)
  @ScopedAdminRoute()
  @ApiOperation({ summary: 'Admin update promotion' })
  update(
    @CurrentUser() actor: AuthUser,
    @Param('promotionId', ParseUUIDPipe) promotionId: string,
    @Body() dto: UpdatePromotionDto,
  ) {
    return this.promotionsService.updateAdmin(actor, promotionId, dto);
  }

  @Post(':promotionId/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.APPROVE_PROMO)
  @ApprovalAction()
  @ApiOperation({ summary: 'Approve PENDING promotion → ACTIVE' })
  approve(
    @CurrentUser() actor: AuthUser,
    @Param('promotionId', ParseUUIDPipe) promotionId: string,
  ) {
    return this.promotionsService.approve(actor.id, promotionId);
  }

  @Post(':promotionId/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.APPROVE_PROMO)
  @ApprovalAction()
  @ApiOperation({ summary: 'Reject PENDING promotion with reason' })
  reject(
    @CurrentUser() actor: AuthUser,
    @Param('promotionId', ParseUUIDPipe) promotionId: string,
    @Body() dto: RejectPromotionDto,
  ) {
    return this.promotionsService.reject(actor.id, promotionId, dto.reason);
  }

  private parseStatus(raw?: string): PromotionStatus | undefined {
    if (!raw) return undefined;
    const value = raw.toUpperCase();
    return Object.values(PromotionStatus).includes(value as PromotionStatus)
      ? (value as PromotionStatus)
      : undefined;
  }
}
