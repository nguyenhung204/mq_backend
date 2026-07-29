import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export type TopProductsRange = '7d' | '30d' | '90d';

const VALID_RANGES: TopProductsRange[] = ['7d', '30d', '90d'];

export class TopProductsQueryDto {
  @ApiPropertyOptional({
    description: 'Time range for aggregation',
    enum: VALID_RANGES,
    default: '30d',
  })
  @IsOptional()
  @IsString()
  @IsIn(VALID_RANGES)
  range?: TopProductsRange;

  @ApiPropertyOptional({
    description: 'Number of top products to return',
    default: 10,
    minimum: 1,
    maximum: 50,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}
