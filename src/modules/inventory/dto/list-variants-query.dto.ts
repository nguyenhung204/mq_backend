import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';

export class ListVariantsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    maxLength: 64,
    description: 'Filter by SKU (case-insensitive contains)',
    example: 'MOUSE',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  q?: string;
}
