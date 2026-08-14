import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsIn,
  IsOptional,
  IsUUID,
} from 'class-validator';

export class ListFinanceTransactionsQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({
    enum: ['ORDER', 'PAYOUT', 'ALL'],
    default: 'ALL',
  })
  @IsOptional()
  @IsIn(['ORDER', 'PAYOUT', 'ALL'])
  type?: 'ORDER' | 'PAYOUT' | 'ALL';

  /**
   * Dual-role inbox selector (same pattern as orders list):
   * - `buyer` → SELF purchases only (even if actor also has SELLER)
   * - `shop` → own shop sales / payouts
   * - omitted → highest granted scope
   */
  @ApiPropertyOptional({ enum: ['buyer', 'shop'] })
  @IsOptional()
  @IsIn(['buyer', 'shop'])
  view?: 'buyer' | 'shop';

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  shopId?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  page?: number;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  pageSize?: number;
}

export class ExportFinanceReportDto {
  @ApiProperty()
  @IsDateString()
  startDate: string;

  @ApiProperty()
  @IsDateString()
  endDate: string;

  @ApiPropertyOptional({ enum: ['ORDER', 'PAYOUT', 'ALL'], default: 'ALL' })
  @IsOptional()
  @IsIn(['ORDER', 'PAYOUT', 'ALL'])
  type?: 'ORDER' | 'PAYOUT' | 'ALL';

  @ApiPropertyOptional({ enum: ['CSV', 'XLSX'], default: 'CSV' })
  @IsOptional()
  @IsEnum({ CSV: 'CSV', XLSX: 'XLSX' } as const)
  @IsIn(['CSV', 'XLSX'])
  format?: 'CSV' | 'XLSX';

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  shopId?: string;
}
