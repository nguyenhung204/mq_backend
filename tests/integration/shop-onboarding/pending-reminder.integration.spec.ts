import {
  applyPendingShop,
  createShopStack,
  registerVerifiedBuyer,
} from '../../helpers/shop.stack';

/** quickstart V5 */
describe('integration/shop-onboarding pending-reminder (V5)', () => {
  it('daily digest enqueues reminder for OPEN NEW_APPLICATION tickets', async () => {
    const stack = createShopStack();
    const buyer = await registerVerifiedBuyer(stack, 'v5@example.com');
    await applyPendingShop(stack, buyer.user.id, { name: 'V5 Shop', taxId: '500' });
    const result = await stack.reminder.runPendingDigest();
    expect(result.reminded).toBeGreaterThanOrEqual(1);
    expect(stack.notify.listJobs().some((j) => j.type === 'shop.pending-reminder')).toBe(true);
  });
});
