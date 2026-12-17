import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { normalizePagination } from '../../../common/pagination';
import { ListingQueryDto } from '../dto/listing-query.dto';
import { ListingService } from './listing.service';

@ApiTags('Listing')
@Controller('products/listing')
export class ListingController {
  constructor(private readonly listingService: ListingService) {}

  @Get()
  @ApiOperation({
    summary:
      'Customer browse — ACTIVE products from APPROVED shops (filters: q, categoryId, shopId, countryCode, minPrice, maxPrice; sort: price-low, price-high)',
  })
  list(@Query() query: ListingQueryDto) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.listingService.list({
      q: query.q,
      categoryId: query.categoryId,
      shopId: query.shopId,
      countryCode: query.countryCode,
      minPrice: query.minPrice,
      maxPrice: query.maxPrice,
      sort: query.sort,
      ...pagination,
    });
  }

  @Get(':productId')
  @ApiOperation({
    summary:
      'Customer product detail (PDP) — ACTIVE + APPROVED shop only; includes variants and shop card',
  })
  getById(@Param('productId', ParseUUIDPipe) productId: string) {
    return this.listingService.getById(productId);
  }
}
