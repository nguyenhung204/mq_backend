import {
  applyPendingShop,
  createShopStack,
  registerVerifiedBuyer,
} from '../../helpers/shop.stack';

describe('ShopService.violation (US3)', () => {
  it('violation on APPROVED → REJECTED + flags + contactAdminRequired', async () => {
    const stack = createShopStack();
    const buyer = await registerVerifiedBuyer(stack, 'viol@example.com');
    const shop = await applyPendingShop(stack, buyer.user.id);
    await stack.shops.approve('admin-1', shop.id);
    const locked = await stack.shops.violationLock('admin-1', shop.id, 'Counterfeit goods');
    expect(locked.status).toBe('REJECTED');
    expect(locked.violationFlag).toBe(true);
    expect(locked.isSuspended).toBe(true);
    expect(locked.contactAdminRequired).toBe(true);
    const me = await stack.shops.getMine(buyer.user.id);
    expect(me.contactAdminRequired).toBe(true);
    expect(stack.sessions.rolesOf(buyer.user.id)).toContain('SELLER');
    expect(stack.mail.listJobs().some((j) => j.type === 'SHOP_VIOLATION')).toBe(true);
    expect(
      stack.store.inAppNotifications.some(
        (n) => n.userId === buyer.user.id && n.event === 'shop.violation_locked',
      ),
    ).toBe(true);
  });

  it('violation on PENDING blocked', async () => {
    const stack = createShopStack();
    const buyer = await registerVerifiedBuyer(stack, 'pendviol@example.com');
    const shop = await applyPendingShop(stack, buyer.user.id);
    await expect(stack.shops.violationLock('admin-1', shop.id)).rejects.toMatchObject({
      response: { code: 'VIOLATION_NOT_ALLOWED' },
    });
  });
});
