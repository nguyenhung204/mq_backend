import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsDateString,
  IsEnum,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { PromotionScope } from '../../../common/constants/promotion-scope';
import { PromotionType } from '../../../common/constants/promotion-type';
import { IsMoneyString } from '../../../common/money/money.validators';

export class CreatePromotionDto {
  @ApiProperty({ minLength: 1, maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name: string;

  @ApiProperty({ enum: PromotionType })
  @IsEnum(PromotionType)
  type: PromotionType;

  @ApiPropertyOptional({
    description:
      'Required for PERCENT / FIXED / VOUCHER. Ignored for FREE_SHIP (stored as 0).',
  })
  @ValidateIf((o: CreatePromotionDto) => o.type !== PromotionType.FREE_SHIP)
  @IsMoneyString({
    allowZero: false,
    allowNegative: false,
    maxDecimals: 2,
    maxValue: '9999999999.99',
  })
  discountValue?: string;

  @ApiPropertyOptional({
    description: 'Required when type = VOUCHER (A–Z, 0–9, _-, 3–40 chars)',
    example: 'SUMMER10',
  })
  @ValidateIf((o: CreatePromotionDto) => o.type === PromotionType.VOUCHER)
  @IsString()
  @MinLength(3)
  @MaxLength(40)
  @Matches(/^[A-Za-z0-9_-]+$/, {
    message: 'code must be alphanumeric (plus _ -)',
  })
  code?: string;

  @ApiPropertyOptional({ description: 'Optional budget as decimal string' })
  @IsOptional()
  @IsMoneyString({
    allowZero: false,
    allowNegative: false,
    maxDecimals: 2,
    maxValue: '999999999999.99',
    wholeOnly: true,
  })
  budget?: string;

  @ApiProperty({ example: '2026-08-01T00:00:00.000Z' })
  @IsDateString()
  startAt: string;

  @ApiProperty({ example: '2026-08-31T23:59:59.000Z' })
  @IsDateString()
  endAt: string;

  @ApiPropertyOptional({
    enum: PromotionScope,
    description:
      'Admin only. PLATFORM = site-wide; TARGETED requires skus and/or categoryIds. Sellers always TARGETED.',
  })
  @IsOptional()
  @IsEnum(PromotionScope)
  scopeType?: PromotionScope;

  @ApiPropertyOptional({ type: [String], description: 'Variant SKU codes' })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  skus?: string[];

  @ApiPropertyOptional({ type: [String], description: 'Category ids' })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  categoryIds?: string[];
}

export class UpdatePromotionDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 120 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ enum: PromotionType })
  @IsOptional()
  @IsEnum(PromotionType)
  type?: PromotionType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsMoneyString({
    allowZero: false,
    allowNegative: false,
    maxDecimals: 2,
    maxValue: '9999999999.99',
  })
  discountValue?: string;

  @ApiPropertyOptional({
    description: 'Voucher code; required when type becomes VOUCHER',
  })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(40)
  @Matches(/^[A-Za-z0-9_-]+$/, {
    message: 'code must be alphanumeric (plus _ -)',
  })
  code?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsMoneyString({
    allowZero: false,
    allowNegative: false,
    maxDecimals: 2,
    maxValue: '999999999999.99',
    wholeOnly: true,
  })
  budget?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  startAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  endAt?: string;

  @ApiPropertyOptional({ enum: PromotionScope })
  @IsOptional()
  @IsEnum(PromotionScope)
  scopeType?: PromotionScope;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  skus?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  categoryIds?: string[];
}

export class RejectPromotionDto {
  @ApiProperty({ minLength: 1, maxLength: 500 })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason: string;
}

export class ListPromotionsQueryDto {
  @ApiPropertyOptional({ enum: ['PENDING', 'ACTIVE', 'REJECTED', 'EXPIRED'] })
  @IsOptional()
  @IsString()
  status?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  page?: number;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  pageSize?: number;
}
