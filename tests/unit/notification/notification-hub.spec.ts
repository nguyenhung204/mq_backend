import { applyPendingShop, createShopStack, registerVerifiedBuyer } from '../../helpers/shop.stack';
import { NotificationArchiveService } from '../../../src/common/notification/notification-archive.service';
import { NotificationHubService } from '../../../src/common/notification/notification-hub.service';
import { NotificationRealtimeService } from '../../../src/common/notification/notification-realtime.service';
import { createUserAccountStack } from '../../helpers/user-account.stack';

describe('NotificationHub (shop apply)', () => {
  it('writes outbox, mails admin, and creates in-app row when admin user exists', async () => {
    const stack = createShopStack();
    const admin = await registerVerifiedBuyer(stack, 'admin@example.com');
    await stack.users.grantRole(admin.user.id, 'ADMIN');

    const buyer = await registerVerifiedBuyer(stack, 'seller-hub@example.com');
    await applyPendingShop(stack, buyer.user.id, { name: 'Hub Shop', taxId: '777' });

    expect(
      stack.store.notificationOutbox.some(
        (o) => o.event === 'shop.application.submitted' && o.status === 'DONE',
      ),
    ).toBe(true);
    expect(stack.mail.listJobs().some((j) => j.type === 'SHOP_APPLICATION_NEW')).toBe(true);
    expect(
      stack.store.inAppNotifications.some(
        (n) => n.userId === admin.user.id && n.event === 'shop.application.submitted',
      ),
    ).toBe(true);

    const listed = await stack.hub.listForUser(admin.user.id);
    expect(listed.length).toBeGreaterThanOrEqual(1);
    const ok = await stack.hub.markRead(admin.user.id, listed[0].id);
    expect(ok).toBe(true);
  });
});

describe('NotificationArchiveService (memory TTL)', () => {
  it('removes in-app rows older than TTL and purges DONE outbox', async () => {
    const base = createUserAccountStack();
    const realtime = new NotificationRealtimeService();
    const hub = new NotificationHubService(base.store, base.mail, realtime);
    const archive = new NotificationArchiveService(base.store);

    const old = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000);
    base.store.inAppNotifications.push({
      id: 'n-old',
      userId: 'u1',
      event: 'shop.approved',
      title: 'old',
      body: 'old',
      payload: {},
      readAt: null,
      createdAt: old,
    });
    base.store.inAppNotifications.push({
      id: 'n-new',
      userId: 'u1',
      event: 'shop.approved',
      title: 'new',
      body: 'new',
      payload: {},
      readAt: null,
      createdAt: new Date(),
    });
    base.store.notificationOutbox.push({
      id: 'o-old',
      event: 'shop.approved',
      payload: {},
      audience: 'user',
      userId: 'u1',
      channels: { mail: true, inApp: true, realtime: true },
      status: 'DONE',
      error: null,
      attempts: 1,
      createdAt: old,
      processedAt: old,
    });

    process.env.NOTIFICATION_TTL_DAYS = '90';
    const result = await archive.runArchive();
    expect(result.archived).toBe(1);
    expect(result.outboxPurged).toBe(1);
    expect(base.store.inAppNotifications.map((n) => n.id)).toEqual(['n-new']);
    expect(base.store.notificationOutbox).toHaveLength(0);

    // hub still constructable after archive (smoke)
    expect(hub).toBeDefined();
  });
});
