import { createUserAccountStack, registerVerifiedBuyer } from './user-account.stack';
import { StorageService } from '../../src/common/storage/storage.service';
import { NotificationHubService } from '../../src/common/notification/notification-hub.service';
import { NotificationRealtimeService } from '../../src/common/notification/notification-realtime.service';
import { ShopRepository } from '../../src/modules/shop/shop.repository';
import { ShopNotificationService } from '../../src/modules/shop/shop-notification.service';
import { ShopReminderProcessor } from '../../src/modules/shop/shop-reminder.processor';
import { ShopService } from '../../src/modules/shop/shop.service';

export function createShopStack() {
  const base = createUserAccountStack();
  const storage = new StorageService(base.store);
  const shopRepo = new ShopRepository(base.store);
  const realtime = new NotificationRealtimeService();
  const hub = new NotificationHubService(base.store, base.mail, realtime);
  const notify = new ShopNotificationService(base.store, hub);
  const reminder = new ShopReminderProcessor(shopRepo, notify);
  const shops = new ShopService(
    shopRepo,
    storage,
    base.sessions,
    base.users,
    notify,
  );
  return { ...base, storage, shopRepo, notify, reminder, shops, hub, realtime };
}

export async function applyPendingShop(
  stack: ReturnType<typeof createShopStack>,
  ownerId: string,
  overrides?: Partial<{ name: string; taxId: string; countryCode: string }>,
) {
  return stack.shops.apply({
    ownerId,
    name: overrides?.name ?? 'Sunrise Mart',
    taxId: overrides?.taxId ?? '0123456789',
    countryCode: overrides?.countryCode ?? 'VN',
    document: {
      filename: 'license.pdf',
      mime: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4 shop-doc'),
    },
  });
}

export { registerVerifiedBuyer };
