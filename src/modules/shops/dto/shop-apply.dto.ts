import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

export class ShopApplyDto {
  @ApiProperty({ minLength: 2, maxLength: 100 })
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name: string;

  @ApiProperty({ pattern: '^[0-9]{1,15}$', description: 'Digits only, max 15' })
  @IsString()
  @Matches(/^[0-9]{1,15}$/, { message: 'taxId must be 1-15 digits' })
  taxId: string;

  @ApiProperty({ minLength: 2, maxLength: 2, example: 'VN' })
  @IsString()
  @Length(2, 2)
  @Matches(/^[A-Za-z]{2}$/, { message: 'countryCode must be a 2-letter code' })
  countryCode: string;

  @ApiProperty({ minLength: 2, maxLength: 100, example: 'Vietcombank' })
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  bankName: string;

  @ApiProperty({ minLength: 5, maxLength: 30, example: '0011004012345' })
  @IsString()
  @MinLength(5)
  @MaxLength(30)
  accountNumber: string;

  @ApiProperty({ minLength: 2, maxLength: 100, example: 'NGUYEN VAN A' })
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  accountName: string;

  @ApiPropertyOptional({
    description: 'Optional payment QR image URL',
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, v) => v != null && v !== '')
  @IsString()
  @IsUrl({ require_tld: false })
  @MaxLength(2048)
  qrUrl?: string | null;
}
