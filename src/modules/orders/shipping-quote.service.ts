import { Injectable } from '@nestjs/common';

export interface ShippingQuoteInput {
  shopId: string;
  itemCount: number;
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
