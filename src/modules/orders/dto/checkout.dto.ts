import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PaymentMethod } from '../../../common/constants/payment-method';

/** N10: upper bounds on a single checkout/quote request. */
export const CHECKOUT_MAX_LINES = 50;
export const CHECKOUT_MAX_QUANTITY = 9999;

export class CheckoutItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  variantId: string;

  @ApiProperty({ minimum: 1, maximum: CHECKOUT_MAX_QUANTITY, example: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(CHECKOUT_MAX_QUANTITY)
  quantity: number;
}

export class ShippingAddressDto {
  @ApiProperty({ maxLength: 120 })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(120)
  fullName: string;

  @ApiProperty({ maxLength: 32 })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(32)
  phone: string;

  @ApiProperty({ maxLength: 200 })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(200)
  line1: string;

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  line2?: string;

  @ApiProperty({ maxLength: 80 })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(80)
  city: string;

  @ApiPropertyOptional({ maxLength: 80 })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  district?: string;

  @ApiPropertyOptional({ maxLength: 20 })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  postalCode?: string;

  @ApiPropertyOptional({ maxLength: 2, default: 'VN' })
  @IsOptional()
  @IsString()
  @MaxLength(2)
  country?: string;
}

export class CheckoutDto {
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

  @ApiProperty({ enum: PaymentMethod })
  @IsEnum(PaymentMethod)
  paymentMethod: PaymentMethod;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({
    description: 'Buyer region display currency (TWD/MYR/VND/SGD/USD); charge remains TWD',
    example: 'MYR',
  })
  @IsOptional()
  @IsString()
  @MaxLength(3)
  displayCurrency?: string;

  @ApiPropertyOptional({
    description:
      'asOf from GET /fx/rates when buyer confirmed display prices; required for non-TWD display lock',
    example: '2026-08-12T06:50:55.915Z',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  fxAsOf?: string;

  @ApiPropertyOptional({
    description:
      'Region the order is placed in (TW, VN, MY, SG; any case). Default: the buyer\'s chosen region (users.region_code). Unknown or disabled: 400 REGION_INVALID. The order keeps this region forever.',
    maxLength: 8,
    example: 'VN',
  })
  @IsOptional()
  @IsString()
  @MaxLength(8)
  regionCode?: string;
}
