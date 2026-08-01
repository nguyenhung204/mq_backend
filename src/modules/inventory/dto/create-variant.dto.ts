import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
  IsNumber,
} from 'class-validator';

export class CreateVariantDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId: string;

  @ApiProperty({ maxLength: 64, example: 'MOUSE-001' })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  sku: string;

  @ApiProperty({ minimum: 0, example: 29.99, description: 'Sell price' })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  sellingPrice: number;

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
