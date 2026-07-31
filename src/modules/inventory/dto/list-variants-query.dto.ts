import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';

export class ListVariantsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    maxLength: 64,
    description: 'Filter by SKU (case-insensitive contains)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  q?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Filter by product' })
  @IsOptional()
  @IsUUID()
  productId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Shop ID (WAREHOUSE/ADMIN: specify any shop; SELLER: ignored)',
  })
  @IsOptional()
  @IsUUID()
  shopId?: string;
}
