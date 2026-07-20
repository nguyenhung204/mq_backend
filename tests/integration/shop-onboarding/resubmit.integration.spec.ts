import {
  applyPendingShop,
  createShopStack,
  registerVerifiedBuyer,
} from '../../helpers/shop.stack';

/** quickstart V3 */
describe('integration/shop-onboarding resubmit (V3)', () => {
  it('REJECTED shop can resubmit to PENDING on same row', async () => {
    const stack = createShopStack();
    const buyer = await registerVerifiedBuyer(stack, 'v3@example.com');
    const shop = await applyPendingShop(stack, buyer.user.id, {
      name: 'V3 Shop',
      taxId: '300',
    });
    await stack.shops.reject('admin', shop.id, 'Blurry document');
    const resubmitted = await applyPendingShop(stack, buyer.user.id, {
      name: 'V3 Shop Updated',
      taxId: '301',
    });
    expect(resubmitted.id).toBe(shop.id);
    expect(resubmitted.status).toBe('PENDING');
    expect(resubmitted.rejectionReason).toBeNull();
    expect(stack.store.shopAudits.some((a) => a.action === 'RESUBMITTED')).toBe(true);
  });
});
