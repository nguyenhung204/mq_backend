import { NoNul } from '../../../common/decorators/no-nul.decorator';
import { ApiProperty } from '@nestjs/swagger';
import { ArrayMinSize, IsArray, IsString } from 'class-validator';

export class RemoveRmaEvidenceDto {
  @ApiProperty({ type: [String], example: ['https://cdn.example/rma/a.webp'] })
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  @NoNul(true)
  urls: string[];
}
