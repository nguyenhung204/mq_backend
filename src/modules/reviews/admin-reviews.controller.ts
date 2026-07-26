import {
  Body,
  Controller,
  Get,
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
import { HideReviewDto } from './dto/hide-review.dto';
import { ListAdminReviewsQueryDto } from './dto/list-admin-reviews-query.dto';
import { ReviewsService } from './reviews.service';

@ApiTags('ProductReviewsAdmin')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/reviews')
export class AdminReviewsController {
  constructor(private readonly reviewsService: ReviewsService) {}

  @Get()
  @RequirePermissions(Permission.MODERATE_REVIEW)
  @ApiOperation({ summary: 'List reviews for moderation' })
  list(@Query() query: ListAdminReviewsQueryDto) {
    return this.reviewsService.listAdmin({
      ...normalizePagination(query.page, query.pageSize),
      status: query.status,
      productId: query.productId,
      shopId: query.shopId,
    });
  }

  @Post(':reviewId/hide')
  @RequirePermissions(Permission.MODERATE_REVIEW)
  @ApiOperation({ summary: 'Hide a review (moderation)' })
  hide(
    @CurrentUser() actor: AuthUser,
    @Param('reviewId', ParseUUIDPipe) reviewId: string,
    @Body() dto: HideReviewDto,
  ) {
    return this.reviewsService.hide(actor, reviewId, dto.reason);
  }

  @Post(':reviewId/unhide')
  @RequirePermissions(Permission.MODERATE_REVIEW)
  @ApiOperation({ summary: 'Unhide a review' })
  unhide(
    @CurrentUser() actor: AuthUser,
    @Param('reviewId', ParseUUIDPipe) reviewId: string,
  ) {
    return this.reviewsService.unhide(actor, reviewId);
  }
}
