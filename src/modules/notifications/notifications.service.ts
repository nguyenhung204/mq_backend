import { Injectable } from '@nestjs/common';
import { Subject } from 'rxjs';
import { Notification } from './entities/notification.entity';
import { NotificationsRepository } from './notifications.repository';

export interface CreateNotificationInput {
  userId: string;
  title: string;
  body: string;
}

export interface NotificationEvent {
  userId: string;
  notification: Notification;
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
    });
    this.stream$.next({ userId: input.userId, notification: saved });
    return saved;
  }

  async listForUser(userId: string): Promise<Notification[]> {
    return this.notificationsRepository.findRecentByUserId(userId);
  }
}
