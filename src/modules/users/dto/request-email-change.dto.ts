import { ApiProperty } from '@nestjs/swagger';
import { IsEmail } from 'class-validator';

export class RequestEmailChangeDto {
  @ApiProperty({ format: 'email' })
  @IsEmail()
  newEmail: string;
}
