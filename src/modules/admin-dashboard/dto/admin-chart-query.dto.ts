import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export type AdminChartRange = '7d' | '30d' | '12m';
const VALID_RANGES: AdminChartRange[] = ['7d', '30d', '12m'];

export class AdminChartQueryDto {
  @ApiPropertyOptional({
    description: 'Time range: 7d (daily), 30d (daily), 12m (monthly)',
    enum: VALID_RANGES,
    default: '30d',
  })
  @IsOptional()
  @IsString()
  @IsIn(VALID_RANGES)
  range?: AdminChartRange;
}

export type TopShopsRange = '7d' | '30d' | '90d';
const VALID_TOP_RANGES: TopShopsRange[] = ['7d', '30d', '90d'];

export class TopShopsQueryDto {
  @ApiPropertyOptional({
    description: 'Time range for aggregation',
    enum: VALID_TOP_RANGES,
    default: '30d',
  })
  @IsOptional()
  @IsString()
  @IsIn(VALID_TOP_RANGES)
  range?: TopShopsRange;

  @ApiPropertyOptional({
    description: 'Number of top shops to return',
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
