import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { FeaturedReviewsQueryDto } from './dto/featured-reviews-query.dto';
import { ReviewsService } from './reviews.service';

@ApiTags('ProductReviews')
@Controller('reviews')
export class PublicReviewsController {
  constructor(private readonly reviewsService: ReviewsService) {}

  @Get('featured')
  @ApiOperation({
    summary:
      'Homepage: high-rated VISIBLE reviews (default minRating=4), newest first',
  })
  featured(@Query() query: FeaturedReviewsQueryDto) {
    return this.reviewsService.listFeatured({
      minRating: query.minRating ?? 4,
      limit: query.limit ?? 12,
    });
  }
}
