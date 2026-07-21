import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';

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
}
