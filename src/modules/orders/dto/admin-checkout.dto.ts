import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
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

  @ApiProperty({ type: [CheckoutItemDto], minItems: 1 })
  @IsArray()
  @ArrayMinSize(1)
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
}

/** Admin preview shipping for a buyer cart. */
export class AdminShippingQuoteDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  buyerId: string;

  @ApiProperty({ type: [CheckoutItemDto], minItems: 1 })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CheckoutItemDto)
  items: CheckoutItemDto[];

  @ApiProperty({ type: ShippingAddressDto })
  @ValidateNested()
  @Type(() => ShippingAddressDto)
  shippingAddress: ShippingAddressDto;
}
