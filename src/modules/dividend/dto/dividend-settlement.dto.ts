import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, Matches } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';

export const ITEM_STATUSES = ['PENDING', 'CREDITED', 'SKIPPED_ZERO', 'SKIPPED_NO_WALLET'] as const;
const QUARTER_RE = /^\d{4}Q[1-4]$/;

/** GET /admin/dividend/settlements/:quarter: items page, optionally one status */
export class SettlementItemsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ITEM_STATUSES })
  @IsOptional()
  @IsIn(ITEM_STATUSES)
  status?: (typeof ITEM_STATUSES)[number];
}

/** GET /dividend/credits: my dividend lines, optionally one quarter */
export class MyDividendCreditsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ example: '2026Q3' })
  @IsOptional()
  @Matches(QUARTER_RE)
  quarter?: string;
}

/** GET /dividend/my-estimate: my slots and expected dividend for one quarter (default: the current one) */
export class MyDividendEstimateQueryDto {
  @ApiPropertyOptional({ example: '2026Q4' })
  @IsOptional()
  @Matches(QUARTER_RE)
  quarter?: string;
}
