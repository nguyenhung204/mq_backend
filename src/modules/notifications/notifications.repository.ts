import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import {
  NotificationMeta,
  NotificationType,
} from '../../common/constants/notification-type';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../common/pagination';
import { Notification } from './entities/notification.entity';

export interface InsertNotificationData {
  userId: string;
  title: string;
  body: string;
  type: NotificationType;
  meta?: NotificationMeta | null;
}

@Injectable()
export class NotificationsRepository {
  constructor(
    @InjectRepository(Notification)
    private readonly orm: Repository<Notification>,
  ) {}

  async insert(data: InsertNotificationData): Promise<Notification> {
    const notification = this.orm.create({
      userId: data.userId,
      title: data.title,
      body: data.body,
      type: data.type,
      meta: data.meta ?? null,
      readAt: null,
    });
    return this.orm.save(notification);
  }

  async listByUserId(
    userId: string,
    pagination: PaginationInput,
  ): Promise<PaginatedResult<Notification>> {
    const { skip, take } = getSkipTake(pagination);
    const [items, total] = await this.orm.findAndCount({
      where: { userId },
      order: { createdAt: 'DESC' },
      skip,
      take,
    });
    return {
      items,
      total,
      page: pagination.page,
      pageSize: pagination.pageSize,
    };
  }

  async countUnreadByUserId(userId: string): Promise<number> {
    return this.orm.count({
      where: { userId, readAt: IsNull() },
    });
  }

  async findOwnedById(
    userId: string,
    notificationId: string,
  ): Promise<Notification | null> {
    return this.orm.findOne({
      where: { id: notificationId, userId },
    });
  }

  async markAllReadByUserId(userId: string): Promise<number> {
    const result = await this.orm.update(
      { userId, readAt: IsNull() },
      { readAt: new Date() },
    );
    return result.affected ?? 0;
  }

  async save(notification: Notification): Promise<Notification> {
    return this.orm.save(notification);
  }
}
