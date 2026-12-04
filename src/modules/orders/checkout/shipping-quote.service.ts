import { Injectable } from '@nestjs/common';
import { SettingsService } from '../../settings/settings.service';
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

/** Flat fee read from the `shippingFeeTwd` setting (admin-editable, default 5.00). Replace with a carrier API later. */
@Injectable()
export class ShippingQuoteService {
  constructor(private readonly settings: SettingsService) {}

  async quote(_input: ShippingQuoteInput): Promise<ShippingQuoteResult> {
    const fee = await this.settings.get<number>('shippingFeeTwd');
    // MQ-07: a fee saved with a fraction before the rule is charged as the whole number the screens show
    return { fee: Math.trunc(fee).toFixed(2) };
  }
}
