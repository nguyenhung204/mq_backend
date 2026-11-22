import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { IsStrictInt } from '../../../common/money/money.validators';

export class CreateTransferItemDto {
  @ApiProperty({ maxLength: 64, example: 'MOUSE-001' })
  @IsString()
  @MaxLength(64)
  sku: string;

  @ApiProperty({ minimum: 1, maximum: 1_000_000, example: 20 })
  @IsStrictInt({ min: 1, max: 1_000_000 })
  quantity: number;
}

export class CreateTransferDto {
  @ApiProperty({ format: 'uuid', description: 'Source warehouse ID' })
  @IsUUID()
  fromWarehouseId: string;

  @ApiProperty({ format: 'uuid', description: 'Destination warehouse ID' })
  @IsUUID()
  toWarehouseId: string;

  @ApiProperty({ type: [CreateTransferItemDto], minItems: 1 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique((i: CreateTransferItemDto) => i.sku, {
    message: 'Duplicate SKU in transfer items',
  })
  @ValidateNested({ each: true })
  @Type(() => CreateTransferItemDto)
  items: CreateTransferItemDto[];

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  shippingNote?: string | null;
}
