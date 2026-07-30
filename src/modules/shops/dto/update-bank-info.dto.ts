import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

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
}
