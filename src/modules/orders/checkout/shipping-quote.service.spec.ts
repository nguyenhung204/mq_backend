import { ShippingQuoteService } from './shipping-quote.service';
import { SETTING_DEFS } from '../../settings/settings.registry';

describe('ShippingQuoteService', () => {
  const make = (value: number) =>
    new ShippingQuoteService({ get: async () => value } as never);

  it('reads the fee from the shippingFeeTwd setting with 2 decimals', async () => {
    expect(await make(12.5).quote({ shopId: 's', itemCount: 1 })).toEqual({ fee: '12.50' });
    expect(await make(0).quote({ shopId: 's', itemCount: 1 })).toEqual({ fee: '0.00' });
  });

  it('keeps the former flat 5.00 as the default', () => {
    expect(SETTING_DEFS.shippingFeeTwd.default).toBe(5);
  });
});
