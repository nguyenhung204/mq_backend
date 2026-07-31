import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { InventorySlipType } from '../../../common/constants/inventory-slip-type';

export class CreateSlipItemDto {
  @ApiProperty({ maxLength: 64, example: 'MOUSE-001' })
  @IsString()
  @MaxLength(64)
  sku: string;

  @ApiProperty({ minimum: 1, example: 50 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  quantity: number;

  @ApiPropertyOptional({
    minimum: 0,
    example: 18.5,
    description: 'Unit cost for this line (per unit). Typical for IN / ADJUST_IN.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  unitCost?: number | null;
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

  @ApiPropertyOptional({ maxLength: 32, example: 'KHO-HN' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  warehouseCode?: string | null;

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
