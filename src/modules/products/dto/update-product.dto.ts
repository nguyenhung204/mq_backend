import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class UpdateProductDto {
  @ApiPropertyOptional({ minLength: 3, maxLength: 200 })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  description?: string;

  @ApiPropertyOptional({ example: 'cat-electronics' })
  @IsOptional()
  @IsString()
  @Matches(/^cat-[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: 'categoryId must be cat-{slug}',
  })
  categoryId?: string;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  attributes?: Record<string, unknown> | null;

  @ApiPropertyOptional({
    type: [String],
    description: 'ISO country codes where this product is available',
    example: ['VN', 'TW'],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  countryCodes?: string[];
}
