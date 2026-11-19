import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsUUID, Matches } from 'class-validator';
import { CommissionType } from '../../common/constants/commission.constants';
import { WalletTxReason } from '../../common/constants/wallet.constants';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Date range (Asia/Taipei days, both inclusive, at most 366 days) of the ledger and wallet exports. */
export class AccountingRangeDto {
  @ApiProperty({ example: '2026-10-01' })
  @Matches(DATE_RE)
  from: string;

  @ApiProperty({ example: '2026-10-31' })
  @Matches(DATE_RE)
  to: string;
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
