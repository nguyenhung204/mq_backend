import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Notification } from './entities/notification.entity';

export interface InsertNotificationData {
  userId: string;
  title: string;
  body: string;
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
      readAt: null,
    });
    return this.orm.save(notification);
  }

  async findRecentByUserId(
    userId: string,
    limit = 50,
  ): Promise<Notification[]> {
    return this.orm.find({
      where: { userId },
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  async save(notification: Notification): Promise<Notification> {
    return this.orm.save(notification);
  }
}
