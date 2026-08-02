import { NotificationNotFoundException } from '../../common/errors/domain.exceptions';
import { NotificationType } from '../../common/constants/notification-type';
import { Notification } from './entities/notification.entity';
import { NotificationEnricherService } from './notification-enricher.service';
import { NotificationsRepository } from './notifications.repository';
import { NotificationsService } from './notifications.service';

describe('NotificationsService', () => {
  const repository = {
    insert: jest.fn(),
    listByUserId: jest.fn(),
    countUnreadByUserId: jest.fn(),
    findOwnedById: jest.fn(),
    markAllReadByUserId: jest.fn(),
    save: jest.fn(),
  };

  const enricher = {
    enrichOne: jest.fn().mockResolvedValue({}),
    enrichBatch: jest.fn().mockResolvedValue(new Map()),
  };

  const service = new NotificationsService(
    repository as unknown as NotificationsRepository,
    enricher as unknown as NotificationEnricherService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    enricher.enrichOne.mockResolvedValue({});
    enricher.enrichBatch.mockResolvedValue(new Map());
  });

  it('creates notification with type and meta and emits view', async () => {
    const saved = {
      id: 'n1',
      userId: 'u1',
      title: 'Shop approved',
      body: 'Your shop is live',
      type: NotificationType.SHOP_APPROVED,
      meta: { shopId: 's1' },
      readAt: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    } as Notification;
    repository.insert.mockResolvedValue(saved);

    const events: unknown[] = [];
    const sub = service.events$.subscribe((e) => events.push(e));

    const result = await service.create({
      userId: 'u1',
      title: 'Shop approved',
      body: 'Your shop is live',
      type: NotificationType.SHOP_APPROVED,
      meta: { shopId: 's1' },
    });

    expect(repository.insert).toHaveBeenCalledWith({
      userId: 'u1',
      title: 'Shop approved',
      body: 'Your shop is live',
      type: NotificationType.SHOP_APPROVED,
      meta: { shopId: 's1' },
    });
    expect(result).toBe(saved);
    expect(events[0]).toEqual({
      userId: 'u1',
      notification: service.toView(saved, {}),
    });
    expect(service.toView(saved, {})).toEqual(
      expect.objectContaining({
        type: NotificationType.SHOP_APPROVED,
        meta: { shopId: 's1' },
        metaNames: {},
      }),
    );
    sub.unsubscribe();
  });

  it('lists paginated items with unreadCount including type/meta', async () => {
    const item = {
      id: 'n1',
      userId: 'u1',
      title: 'New shop application',
      body: 'Shop "A" is pending review',
      type: NotificationType.SHOP_APPLICATION_NEW,
      meta: { shopId: 's1' },
      readAt: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    } as Notification;
    repository.listByUserId.mockResolvedValue({
      items: [item],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    repository.countUnreadByUserId.mockResolvedValue(1);
    enricher.enrichBatch.mockResolvedValue(new Map([['n1', { shopName: 'Test Shop' }]]));

    const result = await service.listForUser('u1', { page: 1, pageSize: 20 });

    expect(repository.listByUserId).toHaveBeenCalledWith('u1', {
      page: 1,
      pageSize: 20,
    });
    expect(result.data.unreadCount).toBe(1);
    expect(result.data.items).toHaveLength(1);
    expect(result.data.items[0]).toEqual(
      expect.objectContaining({
        title: 'New shop application',
        type: NotificationType.SHOP_APPLICATION_NEW,
        meta: { shopId: 's1' },
        metaNames: { shopName: 'Test Shop' },
      }),
    );
    expect(result.data.meta).toEqual({
      page: 1,
      pageSize: 20,
      total: 1,
      totalPages: 1,
    });
  });

  it('marks owned notification as read', async () => {
    const item = {
      id: 'n1',
      userId: 'u1',
      title: 't',
      body: 'b',
      type: NotificationType.GENERIC,
      meta: null,
      readAt: null,
      createdAt: new Date(),
    } as Notification;
    repository.findOwnedById.mockResolvedValue(item);
    repository.save.mockImplementation(async (n) => n);

    const result = await service.markRead('u1', 'n1');

    expect(result.data.readAt).toBeInstanceOf(Date);
    expect(result.data.type).toBe(NotificationType.GENERIC);
    expect(result.data.metaNames).toEqual({});
    expect(repository.save).toHaveBeenCalled();
  });

  it('throws when notification is missing', async () => {
    repository.findOwnedById.mockResolvedValue(null);
    await expect(service.markRead('u1', 'missing')).rejects.toBeInstanceOf(
      NotificationNotFoundException,
    );
  });
});
