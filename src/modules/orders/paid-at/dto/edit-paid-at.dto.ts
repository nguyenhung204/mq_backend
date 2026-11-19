import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsISO8601, IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';

export class EditPaidAtDto {
  @ApiProperty({
    example: '2026-11-10T09:30:00+08:00',
    description: 'New payment date-time (ISO 8601 with an offset or Z). Not in the future, not before the order was created.',
  })
  @IsISO8601({ strict: true })
  paidAt: string;

  @ApiProperty({ minLength: 3, maxLength: 500, example: 'Customer paid on 10 Nov, proof timestamp shows it' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}
