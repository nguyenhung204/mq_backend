import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsDate,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class CreateDividendRateDto {
  @ApiProperty({ example: 12, description: 'Percent, 0..100, at most 2 decimals' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  ratePercent: number;

  @ApiProperty({ example: '2026-12-01', description: 'First Asia/Taipei day the rate applies to; today or later' })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effectiveDate: string;

  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Trimmed; whitespace-only is rejected' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}

export class SetDividendSlotsDto {
  @ApiProperty({ format: 'uuid', description: 'Root account (user id)' })
  @IsUUID()
  userId: string;

  @ApiProperty({ example: 5, description: 'Number of slots the account holds from `quarter` on (absolute, 0 clears)' })
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  slots: number;

  @ApiPropertyOptional({ example: '2026Q4', description: 'Default: the current quarter. A locked quarter is rejected.' })
  @IsOptional()
  @Matches(/^\d{4}Q[1-4]$/)
  quarter?: string;

  @ApiPropertyOptional({ description: 'ISO instant after which the slots no longer count' })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  expiresAt?: Date;

  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Trimmed; whitespace-only is rejected' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}

export class TransferDividendSlotsDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  fromUserId: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  toUserId: string;

  @ApiProperty({ example: 2 })
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  slots: number;

  @ApiPropertyOptional({ example: '2026Q4' })
  @IsOptional()
  @Matches(/^\d{4}Q[1-4]$/)
  quarter?: string;

  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Trimmed; whitespace-only is rejected' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}

export class DividendQuarterQueryDto {
  @ApiPropertyOptional({ example: '2026Q4' })
  @IsOptional()
  @Matches(/^\d{4}Q[1-4]$/)
  quarter?: string;
}

export class DividendSlotHistoryQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}
