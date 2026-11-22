import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { FinanceConfigStatus } from '../../../common/constants/finance-config-status';
import { IsMoneyString } from '../../../common/money/money.validators';

export class CreateFinanceConfigDto {
  @ApiProperty({ example: '5.00', description: 'Platform fee percent' })
  @IsMoneyString({
    allowZero: true,
    allowNegative: false,
    maxDecimals: 2,
    maxValue: '100',
  })
  platformFeePercent: string;

  @ApiProperty({ example: '10.00', description: 'Default MLM commission percent' })
  @IsMoneyString({
    allowZero: true,
    allowNegative: false,
    maxDecimals: 2,
    maxValue: '100',
  })
  commissionPercent: string;

  @ApiPropertyOptional({
    example: '0.99999',
    description: 'USD value of 1 PTS (default 0.99999). Super Admin only.',
  })
  @IsOptional()
  @IsMoneyString({
    allowZero: false,
    allowNegative: false,
    maxDecimals: 8,
    maxValue: '100',
  })
  pointUsdValue?: string;

  @ApiPropertyOptional({ maxLength: 80 })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  gatewayName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  apiKey?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  secretKey?: string;
}

export class RejectFinanceConfigDto {
  @ApiProperty({ minLength: 1, maxLength: 500 })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason: string;
}

export class ListFinanceConfigsQueryDto {
  @ApiPropertyOptional({ enum: FinanceConfigStatus })
  @IsOptional()
  @IsEnum(FinanceConfigStatus)
  status?: FinanceConfigStatus;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  page?: number;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  pageSize?: number;
}
