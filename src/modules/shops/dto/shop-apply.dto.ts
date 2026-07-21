import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length, Matches, MaxLength, MinLength } from 'class-validator';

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
}
