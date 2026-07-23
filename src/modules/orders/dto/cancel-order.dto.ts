import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class CancelOrderDto {
  @ApiProperty({ minLength: 3, maxLength: 500, example: 'Changed my mind' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}
