import { ApiProperty } from '@nestjs/swagger';
import { ArrayMinSize, IsArray, IsString, IsUrl } from 'class-validator';

export class RemoveProductImagesDto {
  @ApiProperty({
    type: [String],
    minItems: 1,
    description: 'Image URLs to remove from the gallery',
  })
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  @IsUrl(
    { require_tld: false, protocols: ['http', 'https'] },
    { each: true },
  )
  urls: string[];
}
