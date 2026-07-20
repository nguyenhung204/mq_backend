import {
  applyPendingShop,
  createShopStack,
  registerVerifiedBuyer,
} from '../../helpers/shop.stack';

describe('ShopService admin (US2)', () => {
  it('approve grants SELLER atomically and keeps BUYER', async () => {
    const stack = createShopStack();
    const buyer = await registerVerifiedBuyer(stack, 'approve@example.com');
    const shop = await applyPendingShop(stack, buyer.user.id);
    const approved = await stack.shops.approve('admin-1', shop.id);
    expect(approved.status).toBe('APPROVED');
    const roles = stack.sessions.rolesOf(buyer.user.id);
    expect(roles).toEqual(expect.arrayContaining(['BUYER', 'SELLER']));
    expect(stack.notify.listJobs().some((j) => j.type === 'shop.approved')).toBe(true);
    expect(stack.mail.listJobs().some((j) => j.type === 'SHOP_APPROVED')).toBe(true);
    expect(
      stack.store.inAppNotifications.some(
        (n) => n.userId === buyer.user.id && n.event === 'shop.approved',
      ),
    ).toBe(true);
  });

  it('reject without reason blocked', async () => {
    const stack = createShopStack();
    const buyer = await registerVerifiedBuyer(stack, 'noreason@example.com');
    const shop = await applyPendingShop(stack, buyer.user.id);
    await expect(stack.shops.reject('admin-1', shop.id, '')).rejects.toMatchObject({
      response: { code: 'REASON_REQUIRED' },
    });
  });

  it('reject with 151 graphemes blocked', async () => {
    const stack = createShopStack();
    const buyer = await registerVerifiedBuyer(stack, 'longreason@example.com');
    const shop = await applyPendingShop(stack, buyer.user.id);
    const reason = 'x'.repeat(151);
    await expect(stack.shops.reject('admin-1', shop.id, reason)).rejects.toMatchObject({
      response: { code: 'REASON_TOO_LONG' },
    });
  });

  it('reject with valid reason → REJECTED + notify', async () => {
    const stack = createShopStack();
    const buyer = await registerVerifiedBuyer(stack, 'rejectok@example.com');
    const shop = await applyPendingShop(stack, buyer.user.id);
    const rejected = await stack.shops.reject('admin-1', shop.id, 'Incomplete documents');
    expect(rejected.status).toBe('REJECTED');
    expect(rejected.rejectionReason).toBe('Incomplete documents');
    expect(stack.notify.listJobs().some((j) => j.type === 'shop.rejected')).toBe(true);
    expect(stack.mail.listJobs().some((j) => j.type === 'SHOP_REJECTED')).toBe(true);
    expect(
      stack.store.inAppNotifications.some(
        (n) => n.userId === buyer.user.id && n.event === 'shop.rejected',
      ),
    ).toBe(true);
  });

  it('concurrent approve after already reviewed → conflict', async () => {
    const stack = createShopStack();
    const buyer = await registerVerifiedBuyer(stack, 'race@example.com');
    const shop = await applyPendingShop(stack, buyer.user.id);
    await stack.shops.approve('admin-1', shop.id);
    await expect(stack.shops.reject('admin-2', shop.id, 'too late')).rejects.toMatchObject({
      response: { code: 'SHOP_NOT_PENDING' },
    });
  });
});
