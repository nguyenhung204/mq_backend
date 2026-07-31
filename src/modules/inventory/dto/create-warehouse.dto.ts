import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class CreateWarehouseDto {
  @ApiProperty({
    maxLength: 32,
    pattern: '^[A-Za-z0-9_-]+$',
    example: 'KHO-HN',
  })
  @IsString()
  @MaxLength(32)
  @Matches(/^[A-Za-z0-9_-]+$/, {
    message: 'code must contain only letters, numbers, hyphens and underscores',
  })
  code: string;

  @ApiPropertyOptional({ maxLength: 200, example: '123 Lê Lợi, Q.1, TP.HCM' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  address?: string | null;

  @ApiPropertyOptional({
    maxLength: 2,
    example: 'VN',
    description: 'ISO 3166-1 alpha-2 country code (default: VN)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2)
  countryCode?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Target shop (WAREHOUSE/ADMIN only; SELLER: ignored)',
  })
  @IsOptional()
  @IsString()
  shopId?: string;
}
