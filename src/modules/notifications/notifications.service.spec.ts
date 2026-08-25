import { NotificationNotFoundException } from '../../common/errors/domain.exceptions';
import { NotificationType } from '../../common/constants/notification-type';
import { UserRole } from '../../common/constants/user-role';
import { NotificationEnricherService } from './notification-enricher.service';
import { NotificationsRepository } from './notifications.repository';
import { NotificationsService } from './notifications.service';

describe('NotificationsService', () => {
  const user = {
    id: 'u1',
    roles: [UserRole.BUYER],
    shopId: null,
  };

  const repository = {
    listInbox: jest.fn(),
    countUnread: jest.fn(),
    findVisibleById: jest.fn(),
    upsertRead: jest.fn(),
    markAllRead: jest.fn(),
    findByIdWithTargets: jest.fn(),
    upsertDeleted: jest.fn(),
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

  it('lists paginated items with unreadCount including type/meta', async () => {
    const item = {
      id: 'n1',
      title: 'New shop application',
      body: 'Shop "A" is pending review',
      type: NotificationType.SHOP_APPLICATION_NEW,
      meta: { shopId: 's1' },
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      receiptReadAt: null,
    };
    repository.listInbox.mockResolvedValue({
      items: [item],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    repository.countUnread.mockResolvedValue(1);
    enricher.enrichBatch.mockResolvedValue(
      new Map([['n1', { shopName: 'Test Shop' }]]),
    );

    const result = await service.listForUser(user, { page: 1, pageSize: 20 });

    expect(repository.listInbox).toHaveBeenCalled();
    expect(result.data.unreadCount).toBe(1);
    expect(result.data.items[0]).toEqual(
      expect.objectContaining({
        title: 'New shop application',
        type: NotificationType.SHOP_APPLICATION_NEW,
        metaNames: { shopName: 'Test Shop' },
        readAt: null,
      }),
    );
  });

  it('marks owned notification as read', async () => {
    const item = {
      id: 'n1',
      title: 't',
      body: 'b',
      type: NotificationType.GENERIC,
      meta: null,
      createdAt: new Date(),
      receiptReadAt: null,
    };
    repository.findVisibleById.mockResolvedValue(item);
    repository.upsertRead.mockResolvedValue({ readAt: new Date() });

    const result = await service.markRead(user, 'n1');

    expect(result.data.readAt).toBeInstanceOf(Date);
    expect(result.data.type).toBe(NotificationType.GENERIC);
    expect(repository.upsertRead).toHaveBeenCalledWith('u1', 'n1');
  });

  it('hides a visible notification for the current user', async () => {
    repository.findVisibleById.mockResolvedValue({
      id: 'n1',
      title: 't',
      body: 'b',
      type: NotificationType.GENERIC,
      meta: null,
      createdAt: new Date(),
      receiptReadAt: null,
    });

    const result = await service.hide(user, 'n1');

    expect(repository.upsertDeleted).toHaveBeenCalledWith('u1', 'n1');
    expect(result.data.id).toBe('n1');
  });

  it('throws when notification is missing', async () => {
    repository.findVisibleById.mockResolvedValue(null);
    await expect(service.markRead(user, 'missing')).rejects.toBeInstanceOf(
      NotificationNotFoundException,
    );
  });

  it('emits skipUserId so SSE can suppress the actor echo', async () => {
    const seen: unknown[] = [];
    const sub = service.events$.subscribe((e) => seen.push(e));
    const notification = {
      id: 'n1',
      title: 't',
      body: 'b',
      type: NotificationType.INVENTORY_SLIP_PENDING,
      meta: null,
      createdAt: new Date(),
      targets: [],
    };
    await service.emitCreated(notification as never, 'actor-1');
    sub.unsubscribe();
    expect(seen).toEqual([
      expect.objectContaining({
        skipUserId: 'actor-1',
        notification: expect.objectContaining({ id: 'n1' }),
      }),
    ]);
  });
});
