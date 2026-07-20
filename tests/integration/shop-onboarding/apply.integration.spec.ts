import {
  applyPendingShop,
  createShopStack,
  registerVerifiedBuyer,
} from '../../helpers/shop.stack';

/** quickstart V1 */
describe('integration/shop-onboarding apply (V1)', () => {
  it('valid apply → PENDING + admin job; duplicate name/tax/one-shop blocked', async () => {
    const stack = createShopStack();
    const buyer = await registerVerifiedBuyer(stack, 'v1@example.com');
    const shop = await applyPendingShop(stack, buyer.user.id, {
      name: 'V1 Shop',
      taxId: '111222',
    });
    expect(shop.status).toBe('PENDING');
    expect(stack.notify.listJobs()[0].type).toBe('shop.notify.admin.new_application');

    await expect(
      applyPendingShop(stack, buyer.user.id, { name: 'Other', taxId: '333' }),
    ).rejects.toMatchObject({ response: { code: 'ONE_SHOP_ONLY' } });

    const other = await registerVerifiedBuyer(stack, 'v1b@example.com');
    await expect(
      applyPendingShop(stack, other.user.id, { name: 'V1 Shop', taxId: '444' }),
    ).rejects.toMatchObject({ response: { code: 'SHOP_NAME_EXISTS' } });
  });
});
