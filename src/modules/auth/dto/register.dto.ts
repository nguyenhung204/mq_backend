import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEmail,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class RegisterDto {
  @ApiProperty({ format: 'email' })
  @IsEmail()
  email: string;

  @ApiProperty({ minLength: 8 })
  @IsString()
  @MinLength(8)
  password: string;

  @ApiPropertyOptional({ minLength: 1, maxLength: 200 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  fullName?: string;

  @ApiPropertyOptional({
    description: 'Referral / affiliate code of upline',
    maxLength: 16,
  })
  @IsOptional()
  @IsString()
  @MaxLength(16)
  referrerCode?: string;

  @ApiPropertyOptional({
    description:
      'Region the user registers in (TW, VN, MY, SG; any case). Default TW. Unknown or disabled: 400 REGION_INVALID.',
    maxLength: 8,
    example: 'VN',
  })
  @IsOptional()
  @IsString()
  @MaxLength(8)
  regionCode?: string;

  @ApiPropertyOptional({
    description:
      'C4: one-time sub-account invite token (from the account owner). The new account becomes that owner\'s sub-account. Cannot be combined with referrerCode. Invalid / used / expired / revoked: 400 SUB_ACCOUNT_INVITE_INVALID.',
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  inviteToken?: string;
}
