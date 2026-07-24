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
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { normalizePagination } from '../../../common/pagination';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import {
  CreatePromotionDto,
  ListPromotionsQueryDto,
  UpdatePromotionDto,
} from '../dto/promotion.dto';
import { PromotionsService } from './promotions.service';

@ApiTags('Promotions')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('promotions')
export class PromotionsController {
  constructor(private readonly promotionsService: PromotionsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions(Permission.MANAGE_PROMO)
  @ApiOperation({
    summary: 'Seller create promotion (PENDING; SKUs must belong to shop)',
  })
  create(@CurrentUser() actor: AuthUser, @Body() dto: CreatePromotionDto) {
    return this.promotionsService.createSeller(actor, dto);
  }

  @Get()
  @RequirePermissions(Permission.MANAGE_PROMO)
  @ApiOperation({ summary: 'List promotions for the current seller shop' })
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: ListPromotionsQueryDto,
  ) {
    const pagination = normalizePagination(query.page, query.pageSize);
    const status = this.parseStatus(query.status);
    return this.promotionsService.listSeller(actor, { ...pagination, status });
  }

  @Get(':promotionId')
  @RequirePermissions(Permission.MANAGE_PROMO)
  @ApiOperation({ summary: 'Get a promotion owned by the current seller shop' })
  get(
    @CurrentUser() actor: AuthUser,
    @Param('promotionId', ParseUUIDPipe) promotionId: string,
  ) {
    return this.promotionsService.getSeller(actor, promotionId);
  }

  @Patch(':promotionId')
  @RequirePermissions(Permission.MANAGE_PROMO)
  @ApiOperation({ summary: 'Update a PENDING seller promotion' })
  update(
    @CurrentUser() actor: AuthUser,
    @Param('promotionId', ParseUUIDPipe) promotionId: string,
    @Body() dto: UpdatePromotionDto,
  ) {
    return this.promotionsService.updateSeller(actor, promotionId, dto);
  }

  private parseStatus(raw?: string): PromotionStatus | undefined {
    if (!raw) return undefined;
    const value = raw.toUpperCase();
    return Object.values(PromotionStatus).includes(value as PromotionStatus)
      ? (value as PromotionStatus)
      : undefined;
  }
}
