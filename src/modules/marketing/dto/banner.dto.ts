import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  BannerLang,
  PUBLIC_BANNER_LANGS,
} from '../../../common/constants/banner-lang';

function toOptionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  return Boolean(value);
}

export class CreateBannerDto {
  @ApiProperty({ minLength: 1, maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title: string;

  @ApiPropertyOptional({ description: 'Optional click-through URL' })
  @IsOptional()
  @IsUrl({ require_tld: false })
  @MaxLength(2048)
  linkUrl?: string;

  @ApiProperty({
    enum: BannerLang,
    default: BannerLang.VI,
    description:
      'VI / EN / TW = locale-specific. ALL = global (shown for every public lang).',
  })
  @IsEnum(BannerLang)
  lang: BannerLang;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @Transform(({ value }) => toOptionalBoolean(value))
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateBannerDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 200 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsUrl({ require_tld: false })
  @MaxLength(2048)
  linkUrl?: string | null;

  @ApiPropertyOptional({
    enum: BannerLang,
    description:
      'VI / EN / TW = locale-specific. ALL = global (shown for every public lang).',
  })
  @IsOptional()
  @IsEnum(BannerLang)
  lang?: BannerLang;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => toOptionalBoolean(value))
  @IsBoolean()
  isActive?: boolean;
}

export class ListBannersQueryDto {
  @ApiPropertyOptional({ enum: BannerLang })
  @IsOptional()
  @IsEnum(BannerLang)
  lang?: BannerLang;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  page?: number;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  pageSize?: number;
}

export class PublicBannersQueryDto {
  @ApiPropertyOptional({
    enum: PUBLIC_BANNER_LANGS,
    default: BannerLang.VI,
    description:
      'Public locale only (VI / EN / TW). Global ALL banners are always included in the response.',
  })
  @IsOptional()
  @IsIn(PUBLIC_BANNER_LANGS)
  lang?: BannerLang.VI | BannerLang.EN | BannerLang.TW;
}
