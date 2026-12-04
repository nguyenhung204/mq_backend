import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsOptional,
  ValidateNested,
} from 'class-validator';
import { IsMoneyString, IsStrictInt } from '../../../common/money/money.validators';

export class LandingCostItemDto {
  @ApiProperty({ example: '10.00' })
  @IsMoneyString({
    allowZero: true,
    allowNegative: false,
    maxDecimals: 2,
    maxValue: '999999999999.99',
    wholeOnly: true,
  })
  unitPrice: string;

  @ApiProperty({ example: 2 })
  @IsStrictInt({ min: 1, max: 1_000_000 })
  quantity: number;

  @ApiPropertyOptional({ example: '0.00', description: 'Line-level discount' })
  @IsOptional()
  @IsMoneyString({
    allowZero: true,
    allowNegative: false,
    maxDecimals: 2,
    maxValue: '999999999999.99',
    wholeOnly: true,
  })
  discount?: string;
}

export class LandingCostRequestDto {
  @ApiProperty({ type: [LandingCostItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => LandingCostItemDto)
  items: LandingCostItemDto[];

  @ApiPropertyOptional({ example: '5.00' })
  @IsOptional()
  @IsMoneyString({
    allowZero: true,
    allowNegative: false,
    maxDecimals: 2,
    maxValue: '999999999999.99',
    wholeOnly: true,
  })
  shippingFee?: string;

  @ApiPropertyOptional({ example: '1.50' })
  @IsOptional()
  @IsMoneyString({
    allowZero: true,
    allowNegative: false,
    maxDecimals: 2,
    maxValue: '999999999999.99',
    wholeOnly: true,
  })
  vatAmount?: string;

  @ApiPropertyOptional({ example: '0.50' })
  @IsOptional()
  @IsMoneyString({
    allowZero: true,
    allowNegative: false,
    maxDecimals: 2,
    maxValue: '999999999999.99',
    wholeOnly: true,
  })
  packagingFee?: string;

  @ApiPropertyOptional({
    example: '0',
    description: 'Order-level promo discount',
  })
  @IsOptional()
  @IsMoneyString({
    allowZero: true,
    allowNegative: false,
    maxDecimals: 2,
    maxValue: '999999999999.99',
    wholeOnly: true,
  })
  promoDiscount?: string;
}
