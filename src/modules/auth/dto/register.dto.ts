import { IsEmail, IsOptional, IsString, IsUUID, MinLength } from 'class-validator';

export class RegisterDto {
  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(8)
  password!: string;

  @IsOptional()
  @IsString()
  fullName?: string;

  /** Affiliate referrer user id (`?ref=` on affiliate link). */
  @IsOptional()
  @IsUUID()
  ref?: string;

  @IsOptional()
  @IsUUID()
  referrerId?: string;
}

export class VerifyOtpDto {
  @IsEmail()
  email!: string;

  @IsString()
  code!: string;
}

export class ResendOtpDto {
  @IsEmail()
  email!: string;
}
