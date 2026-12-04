import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { IsMoneyString } from '../../../common/money/money.validators';

export class CreateVariantDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId: string;

  @ApiProperty({ maxLength: 64, example: 'MOUSE-001' })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  sku: string;

  @ApiProperty({ minimum: 0, example: '29.99', description: 'Sell price' })
  @IsMoneyString({
    allowZero: true,
    allowNegative: false,
    maxDecimals: 2,
    maxValue: '9999999999.99',
    wholeOnly: true,
  })
  sellingPrice: string | number;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'string' },
  })
  @IsOptional()
  @IsObject()
  options?: Record<string, string>;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isEnrollmentPackage?: boolean;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Target shop (WAREHOUSE/ADMIN only; SELLER: ignored)',
  })
  @IsOptional()
  @IsString()
  shopId?: string;
}
