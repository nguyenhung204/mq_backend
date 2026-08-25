import { Injectable } from '@nestjs/common';
import { Subject } from 'rxjs';
import {
  NotificationType,
  type NotificationCategory,
} from '../../common/constants/notification-type';
import { UserRole } from '../../common/constants/user-role';
import { NotificationNotFoundException } from '../../common/errors/domain.exceptions';
import {
  PaginationInput,
  toPaginatedData,
} from '../../common/pagination';
import { Notification } from './entities/notification.entity';
import { NotificationEnricherService } from './notification-enricher.service';
import { NOTIFICATION_CATALOG } from './notification-catalog';
import { userMatchesTargets } from './notification-target.util';
import { NotificationsRepository } from './notifications.repository';
import {
  NotificationView,
  inboxToView,
  toNotificationView,
} from './notification-view';

export interface NotificationEvent {
  targets: Notification['targets'];
  notification: NotificationView;
  skipUserId?: string | null;
}

const CATEGORY_TYPES: Record<string, NotificationType[]> = (() => {
  const map: Record<string, NotificationType[]> = {};
  for (const [type, entry] of Object.entries(NOTIFICATION_CATALOG)) {
    const cat = entry.category;
    if (!map[cat]) map[cat] = [];
    map[cat].push(type as NotificationType);
  }
  return map;
})();

@Injectable()
export class NotificationsService {
  private readonly stream$ = new Subject<NotificationEvent>();

  constructor(
    private readonly notificationsRepository: NotificationsRepository,
    private readonly enricher: NotificationEnricherService,
  ) {}

  get events$() {
    return this.stream$.asObservable();
  }

  async emitCreated(
    notification: Notification,
    skipUserId?: string | null,
  ): Promise<void> {
    const withTargets =
      notification.targets ??
      (await this.notificationsRepository.findByIdWithTargets(notification.id))
        ?.targets ??
      [];
    const metaNames = await this.enricher.enrichOne(notification);
    this.stream$.next({
      targets: withTargets,
      notification: toNotificationView(notification, metaNames, null),
      skipUserId: skipUserId ?? null,
    });
  }

  async listForUser(
    user: { id: string; roles: UserRole[]; shopId: string | null },
    pagination: PaginationInput,
    filter?: { category?: NotificationCategory; unreadOnly?: boolean },
  ) {
    const categoryTypes = filter?.category
      ? CATEGORY_TYPES[filter.category]
      : undefined;
    const [result, unreadCount] = await Promise.all([
      this.notificationsRepository.listInbox(user, pagination, {
        categoryTypes,
        unreadOnly: filter?.unreadOnly,
      }),
      this.notificationsRepository.countUnread(user),
    ]);

    const namesMap = await this.enricher.enrichBatch(result.items);

    return {
      message: 'Notifications retrieved successfully',
      data: {
        ...toPaginatedData(
          result.items.map((item) =>
            inboxToView(item, namesMap.get(item.id) ?? {}),
          ),
          result.total,
          { page: result.page, pageSize: result.pageSize },
        ),
        unreadCount,
      },
    };
  }

  async markRead(
    user: { id: string; roles: UserRole[]; shopId: string | null },
    notificationId: string,
  ) {
    const notification = await this.notificationsRepository.findVisibleById(
      user,
      notificationId,
    );
    if (!notification) {
      throw new NotificationNotFoundException();
    }
    const receipt = await this.notificationsRepository.upsertRead(
      user.id,
      notificationId,
    );
    const metaNames = await this.enricher.enrichOne(notification);
    return {
      message: 'Notification marked as read',
      data: toNotificationView(notification, metaNames, receipt.readAt),
    };
  }

  async markAllRead(user: {
    id: string;
    roles: UserRole[];
    shopId: string | null;
  }) {
    const markedCount = await this.notificationsRepository.markAllRead(user);
    return {
      message: 'All notifications marked as read',
      data: { markedCount },
    };
  }

  async hide(
    user: { id: string; roles: UserRole[]; shopId: string | null },
    notificationId: string,
  ) {
    const notification = await this.notificationsRepository.findVisibleById(
      user,
      notificationId,
    );
    if (!notification) {
      throw new NotificationNotFoundException();
    }
    await this.notificationsRepository.upsertDeleted(user.id, notificationId);
    return {
      message: 'Notification hidden',
      data: { id: notificationId },
    };
  }

  matchesUser(
    user: { id: string; roles: UserRole[]; shopId: string | null },
    targets: NotificationEvent['targets'],
  ): boolean {
    return userMatchesTargets(user, targets ?? []);
  }

  toView(
    notification: Notification,
    metaNames: Record<string, string> = {},
    readAt: Date | null = null,
  ): NotificationView {
    return toNotificationView(notification, metaNames, readAt);
  }
}
