import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { IsMoneyString } from '../../../common/money/money.validators';

export class AddProductVariantDto {
  @ApiProperty({ maxLength: 64 })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  sku: string;

  @ApiProperty({ minimum: 0, description: 'Sell price for this SKU' })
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
}
