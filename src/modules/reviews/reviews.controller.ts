import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UploadedFiles,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  REVIEW_IMAGE_FIELD,
  REVIEW_IMAGE_MAX_BYTES,
  REVIEW_IMAGE_MAX_COUNT,
} from '../../common/constants/review.constants';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { MultipartFilesUpload } from '../../common/decorators/multipart-files-upload.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { normalizePagination } from '../../common/pagination';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { CreateReviewDto } from './dto/create-review.dto';
import { ReplyReviewDto } from './dto/reply-review.dto';
import { UpdateReviewDto } from './dto/update-review.dto';
import { ReviewsService } from './reviews.service';

@ApiTags('ProductReviews')
@Controller('products/:productId/reviews')
export class ReviewsController {
  constructor(private readonly reviewsService: ReviewsService) {}

  @Get('summary')
  @ApiOperation({ summary: 'Public review summary (avg, count, breakdown)' })
  summary(@Param('productId', ParseUUIDPipe) productId: string) {
    return this.reviewsService.summary(productId);
  }

  @Get()
  @ApiOperation({ summary: 'List VISIBLE reviews for a product (public)' })
  list(
    @Param('productId', ParseUUIDPipe) productId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.reviewsService.listPublic(
      productId,
      normalizePagination(query.page, query.pageSize),
    );
  }

  @Post()
  @ApiCookieAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions(Permission.CREATE_REVIEW)
  @ApiOperation({ summary: 'Create product review (verified DELIVERED purchase)' })
  create(
    @CurrentUser() actor: AuthUser,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: CreateReviewDto,
  ) {
    return this.reviewsService.create(actor, productId, dto);
  }

  @Patch(':reviewId')
  @ApiCookieAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions(Permission.CREATE_REVIEW)
  @ApiOperation({ summary: 'Update own review' })
  update(
    @CurrentUser() actor: AuthUser,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('reviewId', ParseUUIDPipe) reviewId: string,
    @Body() dto: UpdateReviewDto,
  ) {
    return this.reviewsService.update(actor, productId, reviewId, dto);
  }

  @Delete(':reviewId')
  @ApiCookieAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions(Permission.CREATE_REVIEW)
  @ApiOperation({ summary: 'Soft-delete own review' })
  remove(
    @CurrentUser() actor: AuthUser,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('reviewId', ParseUUIDPipe) reviewId: string,
  ) {
    return this.reviewsService.remove(actor, productId, reviewId);
  }

  @Post(':reviewId/images')
  @ApiCookieAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions(Permission.CREATE_REVIEW)
  @MultipartFilesUpload({
    field: REVIEW_IMAGE_FIELD,
    maxCount: REVIEW_IMAGE_MAX_COUNT,
    maxBytes: REVIEW_IMAGE_MAX_BYTES,
  })
  @ApiOperation({ summary: 'Upload review images (multipart)' })
  uploadImages(
    @CurrentUser() actor: AuthUser,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('reviewId', ParseUUIDPipe) reviewId: string,
    @UploadedFiles() files: Express.Multer.File[],
  ) {
    return this.reviewsService.uploadImages(actor, productId, reviewId, files);
  }

  @Post(':reviewId/reply')
  @ApiCookieAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions(Permission.REPLY_REVIEW)
  @ApiOperation({ summary: 'Seller upsert reply to a review' })
  reply(
    @CurrentUser() actor: AuthUser,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('reviewId', ParseUUIDPipe) reviewId: string,
    @Body() dto: ReplyReviewDto,
  ) {
    return this.reviewsService.upsertReply(actor, productId, reviewId, dto.body);
  }

  @Delete(':reviewId/reply')
  @ApiCookieAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions(Permission.REPLY_REVIEW)
  @ApiOperation({ summary: 'Seller delete reply' })
  deleteReply(
    @CurrentUser() actor: AuthUser,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('reviewId', ParseUUIDPipe) reviewId: string,
  ) {
    return this.reviewsService.deleteReply(actor, productId, reviewId);
  }
}
