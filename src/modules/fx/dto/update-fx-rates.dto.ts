import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { IsMoneyString } from '../../../common/money/money.validators';

/**
 * Rates are 1 TWD in the quote currency. Upper bounds are sanity caps ~100x the
 * real rate (M13), so a typo such as 31 instead of 0.031 is rejected.
 */
export class FxQuoteRatesDto {
  @ApiProperty({ example: 0.1269 })
  @IsMoneyString({
    allowZero: false,
    allowNegative: false,
    maxDecimals: 8,
    minValue: '0.00000001',
    maxValue: '10',
  })
  MYR: string | number;

  @ApiProperty({ example: 814.09 })
  @IsMoneyString({
    allowZero: false,
    allowNegative: false,
    maxDecimals: 8,
    minValue: '0.00000001',
    maxValue: '100000',
  })
  VND: string | number;

  @ApiProperty({ example: 0.0398 })
  @IsMoneyString({
    allowZero: false,
    allowNegative: false,
    maxDecimals: 8,
    minValue: '0.00000001',
    maxValue: '10',
  })
  SGD: string | number;

  @ApiProperty({ example: 0.031 })
  @IsMoneyString({
    allowZero: false,
    allowNegative: false,
    maxDecimals: 8,
    minValue: '0.00000001',
    maxValue: '10',
  })
  USD: string | number;
}

export class UpdateFxRatesDto {
  @ApiProperty({ type: FxQuoteRatesDto })
  @ValidateNested()
  @Type(() => FxQuoteRatesDto)
  @IsObject()
  rates: FxQuoteRatesDto;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
