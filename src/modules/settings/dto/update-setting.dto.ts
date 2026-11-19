import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class UpdateSettingDto {
  @ApiProperty({
    description:
      'New value: integer, decimal (e.g. 5.25) or boolean depending on the key `kind`; null where the key allows it (see GET /admin/settings for kind/min/max/nullable). Validated against the registry schema in the service.',
    example: 15,
    nullable: true,
  })
  @IsOptional() // whitelisted; the type/range check lives in the settings registry (null is a legal value)
  value: number | boolean | null;

  @ApiProperty({ minLength: 3, maxLength: 500, example: 'Client confirmed XX = 15 days' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}
