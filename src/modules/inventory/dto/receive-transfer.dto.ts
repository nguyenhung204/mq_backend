import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { IsStrictInt } from '../../../common/money/money.validators';

export class ReceiveTransferItemDto {
  @ApiProperty({ maxLength: 64, example: 'MOUSE-001' })
  @IsString()
  @MaxLength(64)
  sku: string;

  @ApiProperty({ minimum: 0, maximum: 1_000_000, example: 18, description: 'Actual quantity received (may differ from shipped)' })
  @IsStrictInt({ min: 0, max: 1_000_000 })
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
