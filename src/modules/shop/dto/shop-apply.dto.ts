import { IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export const TAX_ID_PATTERN = /^[0-9]{1,15}$/;
export const COUNTRY_CODE_PATTERN = /^[A-Z]{2}$/;

export function normalizeShopName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function assertTaxId(taxId: string): void {
  if (!TAX_ID_PATTERN.test(taxId)) {
    throw Object.assign(new Error('TAX_ID_INVALID'), { code: 'TAX_ID_INVALID' });
  }
}

export function graphemeLength(value: string): number {
  return [...value].length;
}

export class ShopApplyDto {
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name!: string;

  @IsString()
  @Matches(TAX_ID_PATTERN)
  taxId!: string;

  @IsString()
  @Matches(COUNTRY_CODE_PATTERN)
  countryCode!: string;

  @IsOptional()
  @IsString()
  documentMime?: string;
}
