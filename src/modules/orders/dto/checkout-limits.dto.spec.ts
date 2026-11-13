import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AdminCheckoutDto } from './admin-checkout.dto';
import { CheckoutDto } from './checkout.dto';
import { ShippingQuoteDto } from './shipping-quote.dto';

const V = '11111111-1111-4111-8111-111111111111';
const address = { fullName: 'A', phone: '1', line1: 'x', city: 'c' };
const items = (n: number, quantity = 1) =>
  Array.from({ length: n }, () => ({ variantId: V, quantity }));

const errorsOf = async (cls: new () => object, body: object) =>
  (await validate(plainToInstance(cls, body))).map((e) => e.property);

describe('checkout request limits (N10)', () => {
  const base = { shippingAddress: address, paymentMethod: 'OFF_PLATFORM' };

  it('accepts 50 lines and quantity 9999', async () => {
    expect(await errorsOf(CheckoutDto, { ...base, items: items(50, 9999) })).toEqual([]);
  });

  it('rejects 51 lines', async () => {
    expect(await errorsOf(CheckoutDto, { ...base, items: items(51) })).toContain('items');
  });

  it('rejects quantity 10000 (nested error)', async () => {
    const errs = await validate(plainToInstance(CheckoutDto, { ...base, items: items(1, 10000) }));
    expect(JSON.stringify(errs)).toContain('"max"');
  });

  it('the shipping quote DTO has the same line cap', async () => {
    const b = { shippingAddress: address };
    expect(await errorsOf(ShippingQuoteDto, { ...b, items: items(51) })).toContain('items');
    expect(await errorsOf(ShippingQuoteDto, { ...b, items: items(50) })).toEqual([]);
  });

  it('the admin checkout DTO has the same line cap', async () => {
    const errs = await errorsOf(AdminCheckoutDto, {
      ...base,
      buyerId: V,
      items: items(51),
    });
    expect(errs).toContain('items');
  });
});
