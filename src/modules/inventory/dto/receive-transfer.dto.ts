import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class ReceiveTransferItemDto {
  @ApiProperty({ maxLength: 64, example: 'MOUSE-001' })
  @IsString()
  @MaxLength(64)
  sku: string;

  @ApiProperty({ minimum: 0, example: 18, description: 'Actual quantity received (may differ from shipped)' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  receivedQuantity: number;
}

export class ReceiveTransferDto {
  @ApiProperty({ type: [ReceiveTransferItemDto], minItems: 1 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique((i: ReceiveTransferItemDto) => i.sku, {
    message: 'Duplicate SKU in received items',
  })
  @ValidateNested({ each: true })
  @Type(() => ReceiveTransferItemDto)
  items: ReceiveTransferItemDto[];

  @ApiPropertyOptional({ maxLength: 500, description: 'Note on receipt (e.g. damage report)' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}
