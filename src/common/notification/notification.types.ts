import { randomUUID } from 'crypto';
import type {
  InAppNotificationRecord,
  NotificationOutboxRecord,
} from '../../infra/memory/memory.store';

export type NotificationAudience = 'admin' | 'user';

export interface PublishNotificationInput {
  event: string;
  payload: Record<string, unknown>;
  audience?: NotificationAudience;
  /** Required when audience=user */
  userId?: string;
  channels?: { mail?: boolean; inApp?: boolean; realtime?: boolean };
  title?: string;
  body?: string;
}

export type NotificationDispatchJob = {
  outboxId: string;
} & Record<string, unknown>;

export function newOutboxId(): string {
  return randomUUID();
}

export function newInAppId(): string {
  return randomUUID();
}

export type { InAppNotificationRecord, NotificationOutboxRecord };
