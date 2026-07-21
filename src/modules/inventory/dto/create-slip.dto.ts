import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { InventorySlipType } from '../../../common/constants/inventory-slip-type';

export class CreateSlipDto {
  @ApiProperty({ maxLength: 64, example: 'MOUSE-001' })
  @IsString()
  @MaxLength(64)
  sku: string;

  @ApiProperty({ minimum: 1, example: 50 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  quantity: number;

  @ApiProperty({ enum: InventorySlipType })
  @IsEnum(InventorySlipType)
  type: InventorySlipType;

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
}
