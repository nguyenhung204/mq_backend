import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsOptional, IsUUID, Matches } from 'class-validator';
import { CommissionType } from '../../common/constants/commission.constants';
import { WalletTxReason } from '../../common/constants/wallet.constants';
import { RefundCaseFilterDto } from '../orders/refund-cases/dto/refund-case.dto';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const REGION_RE = /^[A-Z]{2,8}$/;
const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

const REGION_DOC =
  'Only rows of this region (TW, VN, MY, SG; any case): the region of the order. Rows that belong to no order (e.g. admin wallet adjustments, payouts) have an empty region and are NOT returned. Unknown region: 400 REGION_INVALID.';

/** C3a: `region` filter of the refund-case export (the tracking list does not take it). */
export class RefundCaseExportFilterDto extends RefundCaseFilterDto {
  @ApiPropertyOptional({ description: REGION_DOC, example: 'VN' })
  @IsOptional()
  @Transform(upper)
  @Matches(REGION_RE)
  region?: string;
}

/** Date range (Asia/Taipei days, both inclusive, at most 366 days) of the ledger and wallet exports. */
export class AccountingRangeDto {
  @ApiProperty({ example: '2026-10-01' })
  @Matches(DATE_RE)
  from: string;

  @ApiProperty({ example: '2026-10-31' })
  @Matches(DATE_RE)
  to: string;

  @ApiPropertyOptional({ description: REGION_DOC, example: 'VN' })
  @IsOptional()
  @Transform(upper)
  @Matches(REGION_RE)
  region?: string;
}

export class CommissionExportDto extends AccountingRangeDto {
  @ApiPropertyOptional({
    enum: [
      CommissionType.REFERRAL,
      CommissionType.TEAM,
      CommissionType.GLOBAL,
      CommissionType.LOYALTY,
    ],
  })
  @IsOptional()
  @IsEnum(CommissionType)
  type?: CommissionType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  beneficiaryId?: string;
}

/** C5: the dividend settlement export; `quarter` narrows it to one quarter (all quarters when omitted). */
export class DividendSettlementsExportDto {
  @ApiPropertyOptional({ example: '2026Q3' })
  @IsOptional()
  @Matches(/^\d{4}Q[1-4]$/)
  quarter?: string;
}

export class WalletExportDto extends AccountingRangeDto {
  @ApiPropertyOptional({ enum: WalletTxReason })
  @IsOptional()
  @IsEnum(WalletTxReason)
  reason?: WalletTxReason;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  userId?: string;
}
