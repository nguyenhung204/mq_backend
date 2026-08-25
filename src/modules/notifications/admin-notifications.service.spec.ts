import { NotificationTargetType, NotificationType } from '../../common/constants/notification-type';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import {
  NotificationBroadcastForbiddenException,
  NotificationInvalidTargetsException,
} from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { UsersService } from '../users/users.service';
import { AdminNotificationsService } from './admin-notifications.service';
import { NotificationCenter } from './notification-center.service';
import { NotificationsRepository } from './notifications.repository';

describe('AdminNotificationsService', () => {
  const center = { send: jest.fn() };
  const repo = { listAdminSent: jest.fn() };
  const users = {
    countActive: jest.fn(),
    countActiveByRoles: jest.fn(),
    countActiveByIds: jest.fn(),
  };
  const audit = { info: jest.fn(), error: jest.fn() };

  const service = new AdminNotificationsService(
    center as unknown as NotificationCenter,
    repo as unknown as NotificationsRepository,
    users as unknown as UsersService,
    audit as unknown as AuditLogger,
  );

  const admin: AuthUser = {
    id: 'admin-1',
    email: 'admin@example.com',
    roles: [UserRole.ADMIN],
    status: UserStatus.ACTIVE,
  };

  beforeEach(() => jest.clearAllMocks());

  it('denies composing a system type and writes audit denied', async () => {
    await expect(
      service.create(admin, {
        type: NotificationType.COMMISSION_JOB_FAILED,
        title: 'Job failed',
        body: 'x',
        targets: [{ type: NotificationTargetType.ALL }],
      }),
    ).rejects.toBeInstanceOf(NotificationBroadcastForbiddenException);
    expect(center.send).not.toHaveBeenCalled();
    expect(audit.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin.notification.create',
        outcome: 'denied',
      }),
    );
  });

  it('rejects empty targets', async () => {
    await expect(
      service.create(admin, {
        type: NotificationType.SYSTEM_ANNOUNCEMENT,
        title: 'Hello',
        body: 'World',
        targets: [{ type: 'SHOP_ROLE' as never, value: 'CS' }],
      }),
    ).rejects.toBeInstanceOf(NotificationInvalidTargetsException);
  });

  it('sends a broadcast and writes audit success', async () => {
    users.countActive.mockResolvedValue(12);
    center.send.mockResolvedValue({ id: 'n1' });

    const result = await service.create(admin, {
      type: NotificationType.SYSTEM_ANNOUNCEMENT,
      title: 'Maintenance tonight',
      body: 'We will be down.',
      targets: [{ type: NotificationTargetType.ALL }],
    });

    expect(center.send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: NotificationType.SYSTEM_ANNOUNCEMENT,
        createdBy: 'admin-1',
        recipientCount: 12,
      }),
    );
    expect(audit.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin.notification.create',
        outcome: 'success',
        resourceId: 'n1',
      }),
    );
    expect(result.data).toEqual({ id: 'n1', recipientCount: 12 });
  });
});
