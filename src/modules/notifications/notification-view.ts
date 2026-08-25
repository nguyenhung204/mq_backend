import { Injectable } from '@nestjs/common';
import {
  NotificationMeta,
  NotificationType,
} from '../../common/constants/notification-type';
import { Notification } from './entities/notification.entity';
import { InboxNotification } from './notifications.repository';

export type NotificationView = {
  id: string;
  title: string;
  body: string;
  type: NotificationType;
  meta: NotificationMeta | null;
  metaNames: Record<string, string>;
  readAt: Date | null;
  createdAt: Date;
};

export function toNotificationView(
  notification: Pick<
    Notification,
    'id' | 'title' | 'body' | 'type' | 'meta' | 'createdAt'
  >,
  metaNames: Record<string, string> = {},
  readAt: Date | null = null,
): NotificationView {
  return {
    id: notification.id,
    title: notification.title,
    body: notification.body,
    type: notification.type ?? NotificationType.GENERIC,
    meta: notification.meta ?? null,
    metaNames,
    readAt,
    createdAt: notification.createdAt,
  };
}

export function inboxToView(
  item: InboxNotification,
  metaNames: Record<string, string> = {},
): NotificationView {
  return toNotificationView(item, metaNames, item.receiptReadAt);
}
