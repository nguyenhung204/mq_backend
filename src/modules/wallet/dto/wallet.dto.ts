import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsObject,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { IsMoneyString } from '../../../common/money/money.validators';

export class ConfirmWalletPinDto {
  @ApiProperty({ minLength: 6, maxLength: 6 })
  @IsString()
  @Length(6, 6)
  otp: string;

  @ApiProperty({ description: '6-digit PIN' })
  @IsString()
  @Matches(/^\d{6}$/)
  pin: string;

  @ApiProperty()
  @IsString()
  @Matches(/^\d{6}$/)
  confirmPin: string;
}

export class TransferPreviewDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional({
    description: 'Only for ACTIVE downline (from GET /wallet/transfer/recipients)',
  })
  @IsOptional()
  @IsUUID()
  userId?: string;
}

export class ListTransferRecipientsQueryDto {
  @ApiPropertyOptional({ description: 'Filter by email / fullName (contains)' })
  @IsOptional()
  @IsString()
  q?: string;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(20)
  maxDepth?: number;

  @ApiPropertyOptional({ default: 500 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(500)
  limit?: number;
}

export class TransferDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiProperty({ example: '1000', description: 'Multiple of 1000' })
  @IsMoneyString({
    allowZero: false,
    allowNegative: false,
    maxDecimals: 2,
    maxValue: '999999999999.99',
    wholeOnly: true,
  })
  amount: string | number;

  @ApiProperty()
  @IsString()
  @Matches(/^\d{6}$/)
  pin: string;
}

export class BankInfoDto {
  @ApiProperty({ maxLength: 120 })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(120)
  bankName: string;

  @ApiProperty({ maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(64)
  accountNumber: string;

  @ApiProperty({ maxLength: 120 })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(120)
  accountName: string;
}

export class WithdrawDto {
  @ApiProperty({ example: '1000', description: 'Multiple of 1000, at least the admin minimum' })
  @IsMoneyString({
    allowZero: false,
    allowNegative: false,
    maxDecimals: 2,
    maxValue: '999999999999.99',
    wholeOnly: true,
  })
  amount: string | number;

  @ApiProperty({ type: BankInfoDto })
  @IsObject()
  @ValidateNested()
  @Type(() => BankInfoDto)
  bankInfo: BankInfoDto;

  @ApiProperty()
  @IsString()
  @Matches(/^\d{6}$/)
  pin: string;
}

export class RejectWalletPayoutDto {
  @ApiProperty()
  @IsString()
  @Length(1, 500)
  reason: string;
}

export const PAYOUT_RESOLVE_OUTCOMES = ['COMPLETED', 'FAILED'] as const;
export type PayoutResolveOutcome = (typeof PAYOUT_RESOLVE_OUTCOMES)[number];

export class ResolveWalletPayoutDto {
  @ApiProperty({ enum: PAYOUT_RESOLVE_OUTCOMES })
  @IsIn(PAYOUT_RESOLVE_OUTCOMES)
  outcome: PayoutResolveOutcome;

  @ApiPropertyOptional({
    maxLength: 128,
    description:
      'Bank/gateway reference. Required for COMPLETED when the payout has none yet (PROCESSING); optional for PAID_UNRECONCILED (already has one).',
  })
  @IsOptional()
  @IsString()
  @Length(1, 128)
  gatewayRef?: string;

  @ApiProperty({ minLength: 3, maxLength: 500, description: 'What was verified with the bank (audit trail)' })
  @IsString()
  @Length(3, 500)
  note: string;
}

export class ListMyWithdrawalsQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  page?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(100)
  pageSize?: number;

  @ApiPropertyOptional({
    description: 'PENDING | APPROVED | PROCESSING | COMPLETED | REJECTED | PAY_FAILED | PAID_UNRECONCILED',
  })
  @IsOptional()
  @IsString()
  status?: string;
}

export class ListWalletPayoutsQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  page?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(100)
  pageSize?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  status?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({ description: 'Search by user name or email (ILIKE)' })
  @IsOptional()
  @IsString()
  q?: string;
}

export class ListWalletTxQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  page?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(100)
  pageSize?: number;
}
