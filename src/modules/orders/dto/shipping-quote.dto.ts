import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  ValidateNested,
} from 'class-validator';
import {
  CHECKOUT_MAX_LINES,
  CheckoutItemDto,
  ShippingAddressDto,
} from './checkout.dto';

/** Preview shipping fee — same cart rules as checkout, no order created. */
export class ShippingQuoteDto {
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
