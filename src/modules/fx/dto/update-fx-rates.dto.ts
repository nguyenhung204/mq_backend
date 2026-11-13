import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/**
 * Rates are 1 TWD in the quote currency. Upper bounds are sanity caps ~100x the
 * real rate (M13), so a typo such as 31 instead of 0.031 is rejected.
 */
export class FxQuoteRatesDto {
  @ApiProperty({ example: 0.1269 })
  @Type(() => Number)
  @IsNumber()
  @Min(0.00000001)
  @Max(10)
  MYR: number;

  @ApiProperty({ example: 814.09 })
  @Type(() => Number)
  @IsNumber()
  @Min(0.00000001)
  @Max(100000)
  VND: number;

  @ApiProperty({ example: 0.0398 })
  @Type(() => Number)
  @IsNumber()
  @Min(0.00000001)
  @Max(10)
  SGD: number;

  @ApiProperty({ example: 0.031 })
  @Type(() => Number)
  @IsNumber()
  @Min(0.00000001)
  @Max(10)
  USD: number;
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
