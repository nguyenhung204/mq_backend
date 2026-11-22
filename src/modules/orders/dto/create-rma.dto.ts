import { NoNul } from '../../../common/decorators/no-nul.decorator';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsObject,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class RmaBankInfoDto {
  @ApiProperty({ maxLength: 120, example: 'VCB' })
  @IsString()
  @NoNul()
  @MinLength(1)
  @MaxLength(120)
  bankName: string;

  @ApiProperty({ maxLength: 64, example: '0123456789' })
  @IsString()
  @NoNul()
  @MinLength(1)
  @MaxLength(64)
  accountNumber: string;

  @ApiProperty({ maxLength: 120, example: 'NGUYEN VAN A' })
  @IsString()
  @NoNul()
  @MinLength(1)
  @MaxLength(120)
  accountName: string;
}

export class CreateRmaDto {
  @ApiProperty({ minLength: 3, maxLength: 2000, example: 'Sản phẩm lỗi' })
  @IsString()
  @NoNul()
  @MinLength(3)
  @MaxLength(2000)
  reason: string;

  @ApiProperty({ type: RmaBankInfoDto })
  @IsObject()
  @ValidateNested()
  @Type(() => RmaBankInfoDto)
  bankInfo: RmaBankInfoDto;
}
