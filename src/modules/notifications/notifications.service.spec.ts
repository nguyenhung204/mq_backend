import { NotificationNotFoundException } from '../../common/errors/domain.exceptions';
import { Notification } from './entities/notification.entity';
import { NotificationsRepository } from './notifications.repository';
import { NotificationsService } from './notifications.service';

describe('NotificationsService', () => {
  const repository = {
    insert: jest.fn(),
    findRecentByUserId: jest.fn(),
    countUnreadByUserId: jest.fn(),
    findOwnedById: jest.fn(),
    markAllReadByUserId: jest.fn(),
    save: jest.fn(),
  };

  const service = new NotificationsService(
    repository as unknown as NotificationsRepository,
  );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('lists recent items with unreadCount', async () => {
    const item = {
      id: 'n1',
      userId: 'u1',
      title: 'New shop application',
      body: 'Shop "A" is pending review',
      readAt: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    } as Notification;
    repository.findRecentByUserId.mockResolvedValue([item]);
    repository.countUnreadByUserId.mockResolvedValue(1);

    const result = await service.listForUser('u1');

    expect(result.data.unreadCount).toBe(1);
    expect(result.data.items).toHaveLength(1);
    expect(result.data.items[0].title).toBe('New shop application');
  });

  it('marks owned notification as read', async () => {
    const item = {
      id: 'n1',
      userId: 'u1',
      title: 't',
      body: 'b',
      readAt: null,
      createdAt: new Date(),
    } as Notification;
    repository.findOwnedById.mockResolvedValue(item);
    repository.save.mockImplementation(async (n) => n);

    const result = await service.markRead('u1', 'n1');

    expect(result.data.readAt).toBeInstanceOf(Date);
    expect(repository.save).toHaveBeenCalled();
  });

  it('throws when notification is missing', async () => {
    repository.findOwnedById.mockResolvedValue(null);
    await expect(service.markRead('u1', 'missing')).rejects.toBeInstanceOf(
      NotificationNotFoundException,
    );
  });
});
