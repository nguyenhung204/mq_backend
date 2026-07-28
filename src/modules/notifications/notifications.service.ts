import { Injectable } from '@nestjs/common';
import { Subject } from 'rxjs';
import {
  NotificationMeta,
  NotificationType,
} from '../../common/constants/notification-type';
import { NotificationNotFoundException } from '../../common/errors/domain.exceptions';
import {
  PaginationInput,
  toPaginatedData,
} from '../../common/pagination';
import { Notification } from './entities/notification.entity';
import { NotificationsRepository } from './notifications.repository';

export interface CreateNotificationInput {
  userId: string;
  title: string;
  body: string;
  type: NotificationType;
  meta?: NotificationMeta | null;
}

export type NotificationView = {
  id: string;
  userId: string;
  title: string;
  body: string;
  type: NotificationType;
  meta: NotificationMeta | null;
  readAt: Date | null;
  createdAt: Date;
};

export interface NotificationEvent {
  userId: string;
  notification: NotificationView;
}

@Injectable()
export class NotificationsService {
  private readonly stream$ = new Subject<NotificationEvent>();

  constructor(
    private readonly notificationsRepository: NotificationsRepository,
  ) {}

  get events$() {
    return this.stream$.asObservable();
  }

  async create(input: CreateNotificationInput): Promise<Notification> {
    const saved = await this.notificationsRepository.insert({
      userId: input.userId,
      title: input.title,
      body: input.body,
      type: input.type,
      meta: input.meta ?? null,
    });
    this.stream$.next({
      userId: input.userId,
      notification: this.toView(saved),
    });
    return saved;
  }

  async listForUser(userId: string, pagination: PaginationInput) {
    const [result, unreadCount] = await Promise.all([
      this.notificationsRepository.listByUserId(userId, pagination),
      this.notificationsRepository.countUnreadByUserId(userId),
    ]);

    return {
      message: 'Notifications retrieved successfully',
      data: {
        ...toPaginatedData(
          result.items.map((item) => this.toView(item)),
          result.total,
          { page: result.page, pageSize: result.pageSize },
        ),
        unreadCount,
      },
    };
  }

  async markRead(userId: string, notificationId: string) {
    const notification = await this.notificationsRepository.findOwnedById(
      userId,
      notificationId,
    );
    if (!notification) {
      throw new NotificationNotFoundException();
    }

    if (!notification.readAt) {
      notification.readAt = new Date();
      await this.notificationsRepository.save(notification);
    }

    return {
      message: 'Notification marked as read',
      data: this.toView(notification),
    };
  }

  async markAllRead(userId: string) {
    const markedCount =
      await this.notificationsRepository.markAllReadByUserId(userId);

    return {
      message: 'All notifications marked as read',
      data: { markedCount },
    };
  }

  toView(notification: Notification): NotificationView {
    return {
      id: notification.id,
      userId: notification.userId,
      title: notification.title,
      body: notification.body,
      type: notification.type ?? NotificationType.GENERIC,
      meta: notification.meta ?? null,
      readAt: notification.readAt,
      createdAt: notification.createdAt,
    };
  }
}
