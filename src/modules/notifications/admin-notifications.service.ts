import { Injectable } from '@nestjs/common';
import {
  NotificationSendTarget,
  NotificationTargetType,
  NotificationType,
} from '../../common/constants/notification-type';
import { UserRole } from '../../common/constants/user-role';
import {
  NotificationBroadcastForbiddenException,
  NotificationInvalidTargetsException,
} from '../../common/errors/domain.exceptions';
import { PaginationInput, toPaginatedData } from '../../common/pagination';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { UsersService } from '../users/users.service';
import {
  NOTIFICATION_CATALOG,
  catalogActorsForEntry,
  catalogRolesForEntry,
  getCatalogEntry,
} from './notification-catalog';
import { NotificationCenter } from './notification-center.service';
import { NotificationsRepository } from './notifications.repository';

const ASSIGNABLE: UserRole[] = [
  UserRole.BUYER,
  UserRole.SELLER,
  UserRole.WAREHOUSE,
  UserRole.CS,
  UserRole.ACCOUNTANT,
  UserRole.ADMIN,
  UserRole.SUPER_ADMIN,
];

@Injectable()
export class AdminNotificationsService {
  constructor(
    private readonly center: NotificationCenter,
    private readonly repo: NotificationsRepository,
    private readonly users: UsersService,
    private readonly audit: AuditLogger,
  ) {}

  catalog() {
    return {
      message: 'Notification catalog retrieved',
      data: {
        roles: ASSIGNABLE,
        items: Object.values(NotificationType).map((type) => {
          const entry = getCatalogEntry(type);
          const roleSet = new Set(catalogRolesForEntry(entry));
          return {
            type,
            mode: entry.mode,
            category: entry.category,
            source: entry.source,
            title: entry.title,
            body: entry.body,
            actors: catalogActorsForEntry(entry),
            shopRoles: entry.audience
              .filter((a) => a.kind === 'shopRole')
              .flatMap((a) => (a.kind === 'shopRole' ? a.roles : [])),
            roles: ASSIGNABLE.map((role) => ({
              role,
              granted: roleSet.has(role),
            })),
            allowedSendTargets: entry.allowedSendTargets ?? [],
            locked: entry.mode === 'system',
          };
        }),
      },
    };
  }

  async recipientCount(input: {
    all?: boolean;
    roles?: UserRole[];
    userIds?: string[];
  }) {
    let count = 0;
    if (input.all) {
      count = await this.users.countActive();
    } else if (input.roles?.length) {
      count = await this.users.countActiveByRoles(input.roles);
    } else if (input.userIds?.length) {
      count = await this.users.countActiveByIds([...new Set(input.userIds)]);
    }
    return {
      message: 'Recipient count estimated',
      data: { count },
    };
  }

  async listSent(pagination: PaginationInput) {
    const result = await this.repo.listAdminSent(pagination);
    return {
      message: 'Sent notifications retrieved',
      data: toPaginatedData(
        result.items.map((n) => ({
          id: n.id,
          type: n.type,
          title: n.title,
          body: n.body,
          createdAt: n.createdAt,
          createdBy: n.createdBy,
          recipientCount: n.recipientCount,
          targets: (n.targets ?? []).map((t) => ({
            type: t.targetType,
            value: t.targetValue,
            shopId: t.shopId,
          })),
        })),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async create(
    actor: AuthUser,
    input: {
      type: NotificationType;
      title: string;
      body: string;
      targets: NotificationSendTarget[];
    },
  ) {
    const entry = NOTIFICATION_CATALOG[input.type];
    if (!entry || entry.mode !== 'broadcast') {
      this.audit.info({
        action: 'admin.notification.create',
        outcome: 'denied',
        actorId: actor.id,
        actorEmail: actor.email,
        resourceType: 'notification',
        meta: { type: input.type },
      });
      throw new NotificationBroadcastForbiddenException();
    }
    const targets = normalizeAdminTargets(input.targets);
    if (targets.length === 0) {
      this.audit.info({
        action: 'admin.notification.create',
        outcome: 'denied',
        actorId: actor.id,
        actorEmail: actor.email,
        resourceType: 'notification',
        meta: { type: input.type, reason: 'no_targets' },
      });
      throw new NotificationInvalidTargetsException();
    }

    let recipientCount = 0;
    try {
      recipientCount = await this.estimateCount(targets);
    } catch {
      recipientCount = 0;
    }

    try {
      const saved = await this.center.send({
        type: input.type,
        title: input.title.trim(),
        body: input.body.trim(),
        createdBy: actor.id,
        recipientCount,
        targets,
      });
      this.audit.info({
        action: 'admin.notification.create',
        outcome: 'success',
        actorId: actor.id,
        actorEmail: actor.email,
        resourceType: 'notification',
        resourceId: saved.id,
        meta: {
          type: input.type,
          recipientCount,
          title: input.title.trim().slice(0, 80),
          targets: summarizeTargets(targets),
        },
      });
      return {
        message: 'Notification sent',
        data: {
          id: saved.id,
          recipientCount,
        },
      };
    } catch (err) {
      this.audit.error({
        action: 'admin.notification.create',
        outcome: 'failure',
        actorId: actor.id,
        actorEmail: actor.email,
        resourceType: 'notification',
        reason: err instanceof Error ? err.message : String(err),
        meta: { type: input.type },
      });
      throw err;
    }
  }

  private async estimateCount(targets: NotificationSendTarget[]): Promise<number> {
    if (targets.some((t) => t.type === NotificationTargetType.ALL)) {
      return this.users.countActive();
    }
    const roles = targets
      .filter((t) => t.type === NotificationTargetType.ROLE && t.value)
      .map((t) => t.value as UserRole);
    const userIds = targets
      .filter((t) => t.type === NotificationTargetType.USER && t.value)
      .map((t) => t.value as string);
    const [roleCount, userCount] = await Promise.all([
      roles.length ? this.users.countActiveByRoles(roles) : 0,
      userIds.length ? this.users.countActiveByIds(userIds) : 0,
    ]);
    return roleCount + userCount;
  }
}

function normalizeAdminTargets(
  targets: NotificationSendTarget[],
): NotificationSendTarget[] {
  const out: NotificationSendTarget[] = [];
  for (const t of targets) {
    if (t.type === NotificationTargetType.ALL) {
      out.push({ type: NotificationTargetType.ALL });
      continue;
    }
    if (t.type === NotificationTargetType.ROLE && t.value) {
      if ((ASSIGNABLE as string[]).includes(t.value)) {
        out.push({ type: NotificationTargetType.ROLE, value: t.value });
      }
    }
    if (t.type === NotificationTargetType.USER && t.value) {
      out.push({ type: NotificationTargetType.USER, value: t.value });
    }
  }
  return out;
}

function summarizeTargets(targets: NotificationSendTarget[]) {
  return {
    all: targets.some((t) => t.type === NotificationTargetType.ALL),
    roles: targets
      .filter((t) => t.type === NotificationTargetType.ROLE)
      .map((t) => t.value),
    userCount: targets.filter((t) => t.type === NotificationTargetType.USER)
      .length,
    userIdsSample: targets
      .filter((t) => t.type === NotificationTargetType.USER)
      .map((t) => t.value)
      .slice(0, 5),
  };
}
