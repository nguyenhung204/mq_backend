import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString } from 'class-validator';

export type ChartRange = '7d' | '30d' | '12m';

const VALID_RANGES: ChartRange[] = ['7d', '30d', '12m'];

export class RevenueChartQueryDto {
  @ApiPropertyOptional({
    description: 'Time range: 7d (daily), 30d (daily), 12m (monthly)',
    enum: VALID_RANGES,
    default: '30d',
  })
  @IsOptional()
  @IsString()
  @IsIn(VALID_RANGES)
  range?: ChartRange;

  @ApiPropertyOptional({
    description: 'Include previous period for comparison',
    enum: ['true', 'false'],
    default: 'false',
  })
  @IsOptional()
  @IsString()
  @IsIn(['true', 'false'])
  comparePrevious?: string;
}
