import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Not, Repository } from 'typeorm';
import {
  NotificationMeta,
  NotificationSendTarget,
  NotificationType,
} from '../../common/constants/notification-type';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../common/pagination';
import { Notification } from './entities/notification.entity';
import { NotificationTarget } from './entities/notification-target.entity';
import { NotificationUser } from './entities/notification-user.entity';
import { InboxUser } from './notification-target.util';

export interface InsertNotificationData {
  type: NotificationType;
  title: string;
  body: string;
  meta?: NotificationMeta | null;
  createdBy?: string | null;
  expiresAt?: Date | null;
  recipientCount?: number | null;
  targets: NotificationSendTarget[];
}

export type InboxNotification = Notification & { receiptReadAt: Date | null };

@Injectable()
export class NotificationsRepository {
  constructor(
    @InjectRepository(Notification)
    private readonly orm: Repository<Notification>,
    @InjectRepository(NotificationTarget)
    private readonly targets: Repository<NotificationTarget>,
    @InjectRepository(NotificationUser)
    private readonly receipts: Repository<NotificationUser>,
  ) {}

  async insert(data: InsertNotificationData): Promise<Notification> {
    const notification = this.orm.create({
      type: data.type,
      title: data.title,
      body: data.body,
      meta: data.meta ?? null,
      createdBy: data.createdBy ?? null,
      expiresAt: data.expiresAt ?? null,
      recipientCount: data.recipientCount ?? null,
      targets: data.targets.map((t) =>
        this.targets.create({
          targetType: t.type,
          targetValue: t.value ?? null,
          shopId: t.shopId ?? null,
        }),
      ),
    });
    return this.orm.save(notification);
  }

  async findByIdWithTargets(id: string): Promise<Notification | null> {
    return this.orm.findOne({
      where: { id },
      relations: ['targets'],
    });
  }

  async listInbox(
    user: InboxUser,
    pagination: PaginationInput,
    filter?: { categoryTypes?: NotificationType[]; unreadOnly?: boolean },
  ): Promise<PaginatedResult<InboxNotification>> {
    const { skip, take } = getSkipTake(pagination);
    const qb = this.inboxBase(user);
    if (filter?.categoryTypes?.length) {
      qb.andWhere('n.type IN (:...types)', { types: filter.categoryTypes });
    }
    if (filter?.unreadOnly) {
      qb.andWhere('receipt.read_at IS NULL');
    }
    const total = await this.countDistinct(qb);
    const rows = await qb
      .orderBy('n.created_at', 'DESC')
      .offset(skip)
      .limit(take)
      .getRawAndEntities();

    const items = rows.entities.map((n, i) => {
      const raw = rows.raw[i] as { receipt_read_at?: Date | null };
      return Object.assign(n, {
        receiptReadAt: raw?.receipt_read_at ?? null,
      });
    });
    return {
      items,
      total,
      page: pagination.page,
      pageSize: pagination.pageSize,
    };
  }

  async countUnread(user: InboxUser): Promise<number> {
    return this.countDistinct(
      this.inboxBase(user).andWhere('receipt.read_at IS NULL'),
    );
  }

  async listMatchingIds(user: InboxUser): Promise<string[]> {
    const rows = await this.inboxBase(user).select('n.id', 'id').getRawMany<{
      id: string;
    }>();
    return rows.map((r) => r.id);
  }

  async findVisibleById(
    user: InboxUser,
    notificationId: string,
  ): Promise<InboxNotification | null> {
    const row = await this.inboxBase(user)
      .andWhere('n.id = :nid', { nid: notificationId })
      .getRawAndEntities();
    const entity = row.entities[0];
    if (!entity) return null;
    const raw = row.raw[0] as { receipt_read_at?: Date | null };
    return Object.assign(entity, {
      receiptReadAt: raw?.receipt_read_at ?? null,
    });
  }

  async upsertRead(userId: string, notificationId: string): Promise<NotificationUser> {
    let receipt = await this.receipts.findOne({
      where: { userId, notificationId },
    });
    if (!receipt) {
      receipt = this.receipts.create({
        userId,
        notificationId,
        readAt: new Date(),
        deletedAt: null,
      });
    } else if (!receipt.readAt) {
      receipt.readAt = new Date();
    }
    return this.receipts.save(receipt);
  }

  async upsertDeleted(userId: string, notificationId: string): Promise<void> {
    let receipt = await this.receipts.findOne({
      where: { userId, notificationId },
    });
    if (!receipt) {
      receipt = this.receipts.create({
        userId,
        notificationId,
        readAt: null,
        deletedAt: new Date(),
      });
    } else {
      receipt.deletedAt = new Date();
    }
    await this.receipts.save(receipt);
  }

  async markAllRead(user: InboxUser): Promise<number> {
    const ids = await this.listMatchingIds(user);
    if (ids.length === 0) return 0;
    const existing = await this.receipts.find({
      where: { userId: user.id, notificationId: In(ids) },
    });
    const byId = new Map(existing.map((r) => [r.notificationId, r]));
    const now = new Date();
    const toSave: NotificationUser[] = [];
    for (const id of ids) {
      const row = byId.get(id);
      if (row) {
        if (!row.readAt) {
          row.readAt = now;
          toSave.push(row);
        }
      } else {
        toSave.push(
          this.receipts.create({
            userId: user.id,
            notificationId: id,
            readAt: now,
            deletedAt: null,
          }),
        );
      }
    }
    if (toSave.length === 0) return 0;
    await this.receipts.save(toSave);
    return toSave.length;
  }

  async listAdminSent(
    pagination: PaginationInput,
  ): Promise<PaginatedResult<Notification>> {
    const { skip, take } = getSkipTake(pagination);
    const where = { createdBy: Not(IsNull()) };
    // Paginate the parent table only. Join+skip+take makes TypeORM wrap a
    // DISTINCT subquery and crash on string relations (`databaseName` undefined).
    const [page, total] = await this.orm.findAndCount({
      where,
      order: { createdAt: 'DESC' },
      skip,
      take,
    });
    if (page.length > 0) {
      const targets = await this.targets.find({
        where: { notificationId: In(page.map((n) => n.id)) },
      });
      const byNotification = new Map<string, NotificationTarget[]>();
      for (const t of targets) {
        const list = byNotification.get(t.notificationId) ?? [];
        list.push(t);
        byNotification.set(t.notificationId, list);
      }
      for (const n of page) {
        n.targets = byNotification.get(n.id) ?? [];
      }
    }
    return {
      items: page,
      total,
      page: pagination.page,
      pageSize: pagination.pageSize,
    };
  }

  private async countDistinct(
    qb: ReturnType<NotificationsRepository['inboxBase']>,
  ): Promise<number> {
    const row = await qb
      .clone()
      .select('COUNT(DISTINCT n.id)', 'cnt')
      .getRawOne<{ cnt: string | number }>();
    return Number(row?.cnt ?? 0);
  }

  private inboxBase(user: InboxUser) {
    const roles = user.roles.length > 0 ? user.roles : ['__none__'];
    const qb = this.orm
      .createQueryBuilder('n')
      .innerJoin('n.targets', 't')
      .leftJoin(
        NotificationUser,
        'receipt',
        'receipt.notification_id = n.id AND receipt.user_id = :userId',
        { userId: user.id },
      )
      .where('(n.expires_at IS NULL OR n.expires_at > NOW())')
      .andWhere('receipt.deleted_at IS NULL');

    // `target_value` is varchar; `receipt.user_id` is uuid. Reusing :userId
    // makes Postgres bind $1 as uuid, then `varchar = uuid` throws 42883.
    const matchParams: Record<string, string | string[]> = {
      targetUserId: user.id,
      roles,
    };
    let matchSql = `
          t.target_type = 'ALL'
          OR (t.target_type = 'USER' AND t.target_value = CAST(:targetUserId AS varchar))
          OR (t.target_type = 'ROLE' AND t.target_value IN (:...roles))
        `;
    if (user.shopId) {
      matchSql += `
          OR (
            t.target_type = 'SHOP_ROLE'
            AND t.target_value IN (:...roles)
            AND t.shop_id = :shopId
          )
        `;
      matchParams.shopId = user.shopId;
    }
    return qb
      .andWhere(`(${matchSql})`, matchParams)
      .distinct(true)
      .addSelect('receipt.read_at', 'receipt_read_at');
  }
}
