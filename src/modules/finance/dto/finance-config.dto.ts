import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsNumberString,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { FinanceConfigStatus } from '../../../common/constants/finance-config-status';

export class CreateFinanceConfigDto {
  @ApiProperty({ example: '5.00', description: 'Platform fee percent' })
  @IsNumberString()
  platformFeePercent: string;

  @ApiProperty({ example: '10.00', description: 'Default MLM commission percent' })
  @IsNumberString()
  commissionPercent: string;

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
