import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { PaymentMethod } from '../../../common/constants/payment-method';
import {
  CHECKOUT_MAX_LINES,
  CheckoutItemDto,
  ShippingAddressDto,
} from './checkout.dto';

/** Admin places order on behalf of a buyer. */
export class AdminCheckoutDto {
  @ApiProperty({
    format: 'uuid',
    description: 'Target buyer user id (order.buyerId)',
  })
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

  @ApiProperty({ enum: PaymentMethod })
  @IsEnum(PaymentMethod)
  paymentMethod: PaymentMethod;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({
    description: 'Buyer region display currency snapshot',
    example: 'MYR',
  })
  @IsOptional()
  @IsString()
  @MaxLength(3)
  displayCurrency?: string;

  @ApiPropertyOptional({ description: 'FX asOf from GET /fx/rates at checkout confirm' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  fxAsOf?: string;
}

/** Admin preview shipping for a buyer cart. */
export class AdminShippingQuoteDto {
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
}
