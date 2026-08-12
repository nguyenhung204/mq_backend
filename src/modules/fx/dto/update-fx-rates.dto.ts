import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class FxQuoteRatesDto {
  @ApiProperty({ example: 0.1269 })
  @Type(() => Number)
  @IsNumber()
  @Min(0.00000001)
  MYR: number;

  @ApiProperty({ example: 814.09 })
  @Type(() => Number)
  @IsNumber()
  @Min(0.00000001)
  VND: number;

  @ApiProperty({ example: 0.0398 })
  @Type(() => Number)
  @IsNumber()
  @Min(0.00000001)
  SGD: number;

  @ApiProperty({ example: 0.031 })
  @Type(() => Number)
  @IsNumber()
  @Min(0.00000001)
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
