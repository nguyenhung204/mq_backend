import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  NotificationMeta,
  NotificationSendTarget,
  NotificationTargetType,
  NotificationType,
} from '../../common/constants/notification-type';
import { UserRole } from '../../common/constants/user-role';
import { Shop } from '../shops/entities/shop.entity';
import { Notification } from './entities/notification.entity';
import {
  getCatalogEntry,
  interpolateCatalogText,
  type CatalogAudience,
} from './notification-catalog';
import { NotificationsRepository } from './notifications.repository';
import { NotificationsService } from './notifications.service';

export type DispatchContext = {
  userId?: string;
  buyerId?: string;
  shopId?: string;
  createdByUserId?: string;
  approvedByUserId?: string;
  extraUserIds?: Iterable<string>;
  skipUserId?: string | null;
  title?: string;
  body?: string;
};

export type SendInput = {
  type: NotificationType;
  title: string;
  body: string;
  meta?: NotificationMeta | null;
  createdBy?: string | null;
  expiresAt?: Date | null;
  recipientCount?: number | null;
  targets: NotificationSendTarget[];
  skipUserId?: string | null;
};

@Injectable()
export class NotificationCenter {
  private readonly logger = new Logger(NotificationCenter.name);

  constructor(
    private readonly repo: NotificationsRepository,
    private readonly notifications: NotificationsService,
    @InjectRepository(Shop) private readonly shops: Repository<Shop>,
  ) {}

  /**
   * Domain entry: catalog decides targets. Soft-fail — never throw to callers.
   */
  async dispatch(input: {
    type: NotificationType;
    meta?: NotificationMeta | null;
    context?: DispatchContext;
  }): Promise<Notification | null> {
    try {
      return await this.dispatchOrThrow(input);
    } catch (err) {
      this.logger.warn(
        { err, type: input.type },
        'notification dispatch failed',
      );
      return null;
    }
  }

  async dispatchOrThrow(input: {
    type: NotificationType;
    meta?: NotificationMeta | null;
    context?: DispatchContext;
  }): Promise<Notification> {
    const entry = getCatalogEntry(input.type);
    const ctx: DispatchContext = { ...(input.context ?? {}) };
    const meta = input.meta ?? {};
    if (!ctx.shopId && meta.shopId) ctx.shopId = meta.shopId;
    if (!ctx.userId && meta.userId) ctx.userId = meta.userId;
    if (!ctx.buyerId && meta.buyerId) ctx.buyerId = meta.buyerId;
    if (entry.requiredMeta) {
      for (const key of entry.requiredMeta) {
        if (!meta[key]) {
          throw new Error(`Missing notification meta.${key} for ${input.type}`);
        }
      }
    }
    const vars = { ...meta };
    const title =
      ctx.title?.trim() || interpolateCatalogText(entry.title, vars);
    const body = ctx.body?.trim() || interpolateCatalogText(entry.body, vars);
    const skip = ctx.skipUserId ?? null;
    const targets = await this.resolveCatalogTargets(entry.audience, ctx, skip);
    return this.send({
      type: input.type,
      title,
      body,
      meta,
      skipUserId: skip,
      targets,
    });
  }

  async send(input: SendInput): Promise<Notification> {
    const unique = dedupeTargets(input.targets);
    const skip = input.skipUserId ?? null;
    const filtered = unique.filter((t) => {
      if (skip && t.type === NotificationTargetType.USER && t.value === skip) {
        return false;
      }
      return true;
    });
    if (filtered.length === 0) {
      throw new Error('Notification has no targets');
    }
    const saved = await this.repo.insert({
      type: input.type,
      title: input.title,
      body: input.body,
      meta: input.meta ?? null,
      createdBy: input.createdBy ?? null,
      expiresAt: input.expiresAt ?? null,
      recipientCount: input.recipientCount ?? null,
      targets: filtered,
    });
    const withTargets = await this.repo.findByIdWithTargets(saved.id);
    const notification = withTargets ?? saved;
    if (skip) {
      await this.repo.upsertDeleted(skip, notification.id);
    }
    await this.notifications.emitCreated(notification, skip);
    return notification;
  }

  private async resolveCatalogTargets(
    audience: readonly CatalogAudience[],
    ctx: DispatchContext,
    skipUserId: string | null,
  ): Promise<NotificationSendTarget[]> {
    const out: NotificationSendTarget[] = [];
    let shopOwnerId: string | null | undefined;

    const ownerId = async (): Promise<string | null> => {
      if (shopOwnerId !== undefined) return shopOwnerId;
      if (!ctx.shopId) {
        shopOwnerId = null;
        return null;
      }
      const shop = await this.shops.findOne({
        where: { id: ctx.shopId },
        select: ['id', 'ownerId'],
      });
      shopOwnerId = shop?.ownerId ?? null;
      return shopOwnerId;
    };

    for (const rule of audience) {
      if (rule.kind === 'actor') {
        let id: string | undefined;
        if (rule.actor === 'userId') id = ctx.userId;
        if (rule.actor === 'buyerId') id = ctx.buyerId;
        if (rule.actor === 'createdByUserId') id = ctx.createdByUserId;
        if (rule.actor === 'approvedByUserId') id = ctx.approvedByUserId ?? undefined;
        if (rule.actor === 'shopOwner') id = (await ownerId()) ?? undefined;
        if (id && id !== skipUserId) {
          out.push({ type: NotificationTargetType.USER, value: id });
        }
      } else if (rule.kind === 'roles') {
        for (const role of rule.roles) {
          out.push({ type: NotificationTargetType.ROLE, value: role });
        }
      } else if (rule.kind === 'shopRole') {
        if (!ctx.shopId) continue;
        for (const role of rule.roles) {
          out.push({
            type: NotificationTargetType.SHOP_ROLE,
            value: role,
            shopId: ctx.shopId,
          });
        }
      } else if (rule.kind === 'all') {
        out.push({ type: NotificationTargetType.ALL });
      } else if (rule.kind === 'extraUserIds') {
        for (const id of ctx.extraUserIds ?? []) {
          if (id && id !== skipUserId) {
            out.push({ type: NotificationTargetType.USER, value: id });
          }
        }
      }
    }
    return out;
  }
}

function dedupeTargets(
  targets: NotificationSendTarget[],
): NotificationSendTarget[] {
  const seen = new Set<string>();
  const out: NotificationSendTarget[] = [];
  for (const t of targets) {
    const key = `${t.type}:${t.value ?? ''}:${t.shopId ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

export function targetsFromRoles(roles: UserRole[]): NotificationSendTarget[] {
  return roles.map((role) => ({
    type: NotificationTargetType.ROLE,
    value: role,
  }));
}
