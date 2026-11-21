import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, Matches } from 'class-validator';

/** C4: refuse the sub-account an owner reserved for this e-mail (the code is the one e-mailed, or requested through forgot-password). */
export class DeclineSubAccountDto {
  @ApiProperty({ format: 'email' })
  @IsEmail()
  email: string;

  @ApiProperty({ description: '6-digit code e-mailed to this address' })
  @IsString()
  @Matches(/^[0-9]{6}$/)
  code: string;
}
