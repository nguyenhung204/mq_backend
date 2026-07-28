import { Injectable } from '@nestjs/common';
import {
  NotificationMeta,
  NotificationType,
} from '../../common/constants/notification-type';
import { UserRole } from '../../common/constants/user-role';
import { NotificationsService } from '../notifications/notifications.service';
import { UsersService } from '../users/users.service';

/**
 * Soft-fail in-app notifications for wallet / MLM / commission flows.
 * Never throws — money paths must not fail because notify failed.
 */
@Injectable()
export class WalletNotifyService {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly users: UsersService,
  ) {}

  async toUser(
    userId: string,
    title: string,
    body: string,
    type: NotificationType,
    meta?: NotificationMeta | null,
  ): Promise<void> {
    try {
      await this.notifications.create({
        userId,
        title,
        body,
        type,
        meta,
      });
    } catch {
      // non-blocking
    }
  }

  async toUsers(
    userIds: Iterable<string>,
    title: string,
    body: string,
    type: NotificationType,
    meta?: NotificationMeta | null,
  ): Promise<void> {
    const unique = [...new Set([...userIds].filter(Boolean))];
    await Promise.all(
      unique.map((id) => this.toUser(id, title, body, type, meta)),
    );
  }

  /** Accountants + Admins + Super Admins (wallet payout ops). */
  async toPayoutStaff(
    title: string,
    body: string,
    type: NotificationType,
    meta?: NotificationMeta | null,
  ): Promise<void> {
    try {
      const [accountants, admins, superAdmins] = await Promise.all([
        this.users.findActiveByRole(UserRole.ACCOUNTANT),
        this.users.findActiveByRole(UserRole.ADMIN),
        this.users.findActiveByRole(UserRole.SUPER_ADMIN),
      ]);
      const ids = [...accountants, ...admins, ...superAdmins].map((u) => u.id);
      await this.toUsers(ids, title, body, type, meta);
    } catch {
      // non-blocking
    }
  }
}
