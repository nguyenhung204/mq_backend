import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { CHECKOUT_MAX_LINES, CheckoutItemDto, ShippingAddressDto } from './checkout.dto';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class ManualOrderBuyerQueryDto {
  @ApiProperty({ description: 'Buyer account ID (uuid) or email' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(320)
  q: string;
}

export class ManualOrderDateDto {
  @ApiProperty({ example: '2026-12-01', description: 'Completion (delivery) date, Asia/Taipei' })
  @Matches(DATE_ONLY)
  completionDate: string;
}

export class ManualOrderDto extends ManualOrderDateDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  buyerId: string;

  @ApiProperty({ type: [CheckoutItemDto], minItems: 1, maxItems: CHECKOUT_MAX_LINES })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(CHECKOUT_MAX_LINES)
  @ValidateNested({ each: true })
  @Type(() => CheckoutItemDto)
  items: CheckoutItemDto[];

  @ApiProperty({ type: ShippingAddressDto })
  @ValidateNested()
  @Type(() => ShippingAddressDto)
  shippingAddress: ShippingAddressDto;

  @ApiProperty({ minLength: 3, maxLength: 500 })
  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;

  @ApiPropertyOptional({ description: 'Whole TWD; absent = the fee configured in Settings' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  shippingFee?: number;
}
