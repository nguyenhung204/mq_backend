import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

export class UpdateBankInfoDto {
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

  @ApiProperty({ description: 'Wallet PIN (6 digits) — re-auth for payout destination changes' })
  @IsString()
  @Matches(/^\d{6}$/)
  pin: string;
}
