import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { InventorySlipType } from '../../../common/constants/inventory-slip-type';
import { IsStrictInt } from '../../../common/money/money.validators';

export class CreateSlipItemDto {
  @ApiProperty({ maxLength: 64, example: 'MOUSE-001' })
  @IsString()
  @MaxLength(64)
  sku: string;

  @ApiProperty({ minimum: 1, maximum: 1_000_000, example: 50 })
  @IsStrictInt({ min: 1, max: 1_000_000 })
  quantity: number;
}

export class CreateSlipDto {
  @ApiProperty({ enum: InventorySlipType })
  @IsEnum(InventorySlipType)
  type: InventorySlipType;

  @ApiProperty({ type: [CreateSlipItemDto], minItems: 1 })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateSlipItemDto)
  items: CreateSlipItemDto[];

  @ApiProperty({ maxLength: 32, example: 'KHO-HN' })
  @IsString()
  @MaxLength(32)
  warehouseCode: string;

  @ApiPropertyOptional({ maxLength: 300 })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  locationNote?: string | null;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Target shop (WAREHOUSE/ADMIN only; SELLER: ignored)',
  })
  @IsOptional()
  @IsString()
  shopId?: string;
}
