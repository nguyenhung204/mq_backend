import { Injectable } from '@nestjs/common';
import { OrderShippingAddress } from '../entities/order.entity';

export interface ShippingQuoteInput {
  shopId: string;
  itemCount: number;
  /** Destination — unused by flat stub; required by carrier APIs later. */
  shippingAddress?: OrderShippingAddress;
}

export interface ShippingQuoteResult {
  fee: string;
}

/** Flat-fee stub — replace with carrier API later. */
@Injectable()
export class ShippingQuoteService {
  private readonly flatFeeUsd = '5.00';

  async quote(_input: ShippingQuoteInput): Promise<ShippingQuoteResult> {
    return { fee: this.flatFeeUsd };
  }
}
