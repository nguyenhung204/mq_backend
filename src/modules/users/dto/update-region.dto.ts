import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class UpdateRegionDto {
  @ApiProperty({
    description:
      'Region the user is in now (TW, VN, MY, SG; any case). Unknown or disabled: 400 REGION_INVALID.',
    maxLength: 8,
    example: 'VN',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(8)
  regionCode: string;
}
