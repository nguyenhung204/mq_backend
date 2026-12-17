import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';
import { LISTING_SORTS, ListingSort } from '../catalog/products.repository';

export class ListingQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Search by product title' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @ApiPropertyOptional({ example: 'cat-electronics' })
  @IsOptional()
  @IsString()
  @Matches(/^cat-[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: 'categoryId must be cat-{slug}',
  })
  categoryId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Only products belonging to this shop (empty list if not public)',
  })
  @IsOptional()
  @IsUUID()
  shopId?: string;

  @ApiPropertyOptional({
    description: 'Filter products available in this country (ISO 3166-1 alpha-2)',
    example: 'VN',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2)
  countryCode?: string;

  @ApiPropertyOptional({
    minimum: 0,
    description:
      'At least one variant sellingPrice >= minPrice (same SKU as maxPrice when both set)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  minPrice?: number;

  @ApiPropertyOptional({
    minimum: 0,
    description:
      'At least one variant sellingPrice <= maxPrice (same SKU as minPrice when both set)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  maxPrice?: number;

  @ApiPropertyOptional({
    enum: LISTING_SORTS,
    description: 'Order of the whole result by the lowest variant price; omitted = newest first',
  })
  @IsOptional()
  @IsIn(LISTING_SORTS)
  sort?: ListingSort;
}
