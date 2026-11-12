import 'reflect-metadata';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { ShopStorefrontController } from './shop-storefront.controller';

describe('ShopStorefrontController guards (PP10, PP12)', () => {
  const guardsOf = (target: object): unknown[] =>
    (Reflect.getMetadata('__guards__', target) as unknown[] | undefined) ?? [];
  const proto = ShopStorefrontController.prototype;

  it('PP10: payment-profile requires login (JwtAuthGuard on the handler)', () => {
    expect(guardsOf(proto.getPaymentProfile)).toContain(JwtAuthGuard);
  });

  it('PP12: the public storefront needs no login (no guard on handler or class)', () => {
    expect(guardsOf(proto.getStorefront)).toEqual([]);
    expect(guardsOf(ShopStorefrontController)).toEqual([]);
  });
});
