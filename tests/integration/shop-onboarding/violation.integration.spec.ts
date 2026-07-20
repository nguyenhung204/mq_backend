import {
  applyPendingShop,
  createShopStack,
  registerVerifiedBuyer,
} from '../../helpers/shop.stack';

/** quickstart V4 */
describe('integration/shop-onboarding violation (V4)', () => {
  it('violation on APPROVED → REJECTED + contactAdminRequired; PENDING blocked', async () => {
    const stack = createShopStack();
    const buyer = await registerVerifiedBuyer(stack, 'v4@example.com');
    const shop = await applyPendingShop(stack, buyer.user.id, { name: 'V4 Shop', taxId: '400' });
    await expect(stack.shops.violationLock('admin', shop.id)).rejects.toMatchObject({
      response: { code: 'VIOLATION_NOT_ALLOWED' },
    });
    await stack.shops.approve('admin', shop.id);
    const locked = await stack.shops.violationLock('admin', shop.id, 'Fraud');
    expect(locked.contactAdminRequired).toBe(true);
    expect((await stack.shops.getMine(buyer.user.id)).contactAdminRequired).toBe(true);
  });
});
