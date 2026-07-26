import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNumberString,
  IsOptional,
  Min,
  ValidateNested,
} from 'class-validator';

export class LandingCostItemDto {
  @ApiProperty({ example: '10.00' })
  @IsNumberString()
  unitPrice: string;

  @ApiProperty({ example: 2 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  quantity: number;

  @ApiPropertyOptional({ example: '0.00', description: 'Line-level discount' })
  @IsOptional()
  @IsNumberString()
  discount?: string;
}

export class LandingCostRequestDto {
  @ApiProperty({ type: [LandingCostItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => LandingCostItemDto)
  items: LandingCostItemDto[];

  @ApiPropertyOptional({ example: '5.00' })
  @IsOptional()
  @IsNumberString()
  shippingFee?: string;

  @ApiPropertyOptional({ example: '1.50' })
  @IsOptional()
  @IsNumberString()
  vatAmount?: string;

  @ApiPropertyOptional({ example: '0.50' })
  @IsOptional()
  @IsNumberString()
  packagingFee?: string;

  @ApiPropertyOptional({
    example: '0',
    description: 'Order-level promo discount',
  })
  @IsOptional()
  @IsNumberString()
  promoDiscount?: string;
}
