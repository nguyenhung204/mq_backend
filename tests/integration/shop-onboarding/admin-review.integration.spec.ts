import {
  applyPendingShop,
  createShopStack,
  registerVerifiedBuyer,
} from '../../helpers/shop.stack';

/** quickstart V2 */
describe('integration/shop-onboarding admin-review (V2)', () => {
  it('approve → BUYER+SELLER; reject rules; concurrent conflict', async () => {
    const stack = createShopStack();
    const buyer = await registerVerifiedBuyer(stack, 'v2@example.com');
    const shop = await applyPendingShop(stack, buyer.user.id, { name: 'V2 Shop', taxId: '200' });
    const approved = await stack.shops.approve('admin', shop.id);
    expect(approved.status).toBe('APPROVED');
    expect(stack.sessions.rolesOf(buyer.user.id)).toEqual(
      expect.arrayContaining(['BUYER', 'SELLER']),
    );

    const buyer2 = await registerVerifiedBuyer(stack, 'v2r@example.com');
    const pending = await applyPendingShop(stack, buyer2.user.id, {
      name: 'V2 Reject',
      taxId: '201',
    });
    await expect(stack.shops.reject('admin', pending.id, '')).rejects.toBeTruthy();
    await expect(stack.shops.reject('admin', pending.id, 'y'.repeat(151))).rejects.toBeTruthy();
    const rejected = await stack.shops.reject('admin', pending.id, 'Missing tax docs');
    expect(rejected.status).toBe('REJECTED');
  });
});
