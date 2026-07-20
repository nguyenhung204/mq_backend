import { Injectable } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import type {
  InAppNotificationRecord,
  NotificationOutboxRecord,
  NotificationOutboxStatus,
} from '../../../infra/memory/memory.store';
import { usePrismaPersistence } from '../../../infra/persistence/use-prisma';
import { PrismaService } from '../../../prisma/prisma.service';

function asRecord(value: Prisma.JsonValue): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function mapChannels(value: Prisma.JsonValue): NotificationOutboxRecord['channels'] {
  const o = asRecord(value);
  return {
    mail: o.mail !== false,
    inApp: o.inApp !== false,
    realtime: o.realtime !== false,
  };
}

function mapOutbox(row: {
  id: string;
  event: string;
  payload: Prisma.JsonValue;
  audience: string;
  userId: string | null;
  channels: Prisma.JsonValue;
  status: string;
  error: string | null;
  attempts: number;
  createdAt: Date;
  processedAt: Date | null;
}): NotificationOutboxRecord {
  return {
    id: row.id,
    event: row.event,
    payload: asRecord(row.payload),
    audience: row.audience === 'user' ? 'user' : 'admin',
    userId: row.userId,
    channels: mapChannels(row.channels),
    status: row.status as NotificationOutboxStatus,
    error: row.error,
    attempts: row.attempts,
    createdAt: row.createdAt,
    processedAt: row.processedAt,
  };
}

function mapInApp(row: {
  id: string;
  userId: string;
  outboxId: string | null;
  event: string;
  title: string;
  body: string;
  payload: Prisma.JsonValue;
  readAt: Date | null;
  createdAt: Date;
}): InAppNotificationRecord {
  return {
    id: row.id,
    userId: row.userId,
    outboxId: row.outboxId,
    event: row.event,
    title: row.title,
    body: row.body,
    payload: asRecord(row.payload),
    readAt: row.readAt,
    createdAt: row.createdAt,
  };
}

@Injectable()
export class NotificationPrismaStore {
  constructor(private readonly prisma: PrismaService) {}

  active(): boolean {
    return usePrismaPersistence(this.prisma);
  }

  private client(): PrismaClient {
    const c = this.prisma.clientOrNull;
    if (!c) throw new Error('PRISMA_NOT_CONNECTED');
    return c;
  }

  async createOutbox(row: NotificationOutboxRecord): Promise<void> {
    const db = this.client();
    await db.notificationOutbox.create({
      data: {
        id: row.id,
        event: row.event,
        payload: row.payload as Prisma.InputJsonValue,
        audience: row.audience,
        userId: row.userId,
        channels: row.channels as unknown as Prisma.InputJsonValue,
        status: row.status,
        error: row.error,
        attempts: row.attempts,
        createdAt: row.createdAt,
        processedAt: row.processedAt,
      },
    });
  }

  async getOutbox(id: string): Promise<NotificationOutboxRecord | null> {
    const row = await this.client().notificationOutbox.findUnique({ where: { id } });
    return row ? mapOutbox(row) : null;
  }

  async updateOutbox(
    id: string,
    patch: Partial<Pick<NotificationOutboxRecord, 'status' | 'error' | 'attempts' | 'processedAt'>>,
  ): Promise<void> {
    await this.client().notificationOutbox.update({
      where: { id },
      data: {
        ...(patch.status != null ? { status: patch.status } : {}),
        ...(patch.error !== undefined ? { error: patch.error } : {}),
        ...(patch.attempts != null ? { attempts: patch.attempts } : {}),
        ...(patch.processedAt !== undefined ? { processedAt: patch.processedAt } : {}),
      },
    });
  }

  /** FAILED / stuck PROCESSING / orphan PENDING (never picked up) eligible for re-dispatch. */
  async listRetryableOutbox(maxAttempts: number, limit = 50): Promise<NotificationOutboxRecord[]> {
    const stuckBefore = new Date(Date.now() - 5 * 60 * 1000);
    const rows = await this.client().notificationOutbox.findMany({
      where: {
        attempts: { lt: maxAttempts },
        OR: [
          { status: 'FAILED' },
          { status: 'PROCESSING', updatedAt: { lt: stuckBefore } },
          { status: 'PENDING', createdAt: { lt: stuckBefore } },
        ],
      },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
    return rows.map(mapOutbox);
  }

  async createInApp(row: InAppNotificationRecord): Promise<void> {
    try {
      await this.client().inAppNotification.create({
        data: {
          id: row.id,
          userId: row.userId,
          outboxId: row.outboxId ?? null,
          event: row.event,
          title: row.title,
          body: row.body,
          payload: row.payload as Prisma.InputJsonValue,
          readAt: row.readAt,
          createdAt: row.createdAt,
        },
      });
    } catch (err) {
      // Retry-safe: same user+outbox already written
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002' &&
        row.outboxId
      ) {
        return;
      }
      throw err;
    }
  }

  async listInApp(
    userId: string,
    opts?: { unreadOnly?: boolean; limit?: number },
  ): Promise<InAppNotificationRecord[]> {
    const limit = opts?.limit ?? 50;
    const rows = await this.client().inAppNotification.findMany({
      where: {
        userId,
        ...(opts?.unreadOnly ? { readAt: null } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return rows.map(mapInApp);
  }

  async markRead(userId: string, notificationId: string): Promise<boolean> {
    const result = await this.client().inAppNotification.updateMany({
      where: { id: notificationId, userId, readAt: null },
      data: { readAt: new Date() },
    });
    if (result.count > 0) return true;
    const existing = await this.client().inAppNotification.findFirst({
      where: { id: notificationId, userId },
    });
    return existing != null;
  }

  async markAllRead(userId: string): Promise<number> {
    const result = await this.client().inAppNotification.updateMany({
      where: { userId, readAt: null },
      data: { readAt: new Date() },
    });
    return result.count;
  }

  async findAdminRecipients(): Promise<Array<{ userId: string | null; email: string }>> {
    const rows = await this.client().user.findMany({
      where: {
        status: 'ACTIVE',
        roles: {
          some: {
            role: { code: { in: ['ADMIN', 'SUPER_ADMIN'] } },
          },
        },
      },
      select: { id: true, email: true },
    });
    return rows.map((r) => ({ userId: r.id, email: r.email.toLowerCase() }));
  }

  async findUserEmail(userId: string): Promise<string | null> {
    const row = await this.client().user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    return row?.email?.toLowerCase() ?? null;
  }

  /**
   * Move in-app rows older than cutoff into archive; purge old DONE outbox.
   */
  async archiveOlderThan(cutoff: Date): Promise<{ archived: number; outboxPurged: number }> {
    const db = this.client();
    const old = await db.inAppNotification.findMany({
      where: { createdAt: { lt: cutoff } },
      take: 500,
    });
    if (old.length === 0) {
      const outboxPurged = await this.purgeDoneOutbox(cutoff);
      return { archived: 0, outboxPurged };
    }

    const now = new Date();
    await db.$transaction([
      db.inAppNotificationArchive.createMany({
        data: old.map((r) => ({
          id: r.id,
          userId: r.userId,
          outboxId: r.outboxId,
          event: r.event,
          title: r.title,
          body: r.body,
          payload: r.payload as Prisma.InputJsonValue,
          readAt: r.readAt,
          createdAt: r.createdAt,
          archivedAt: now,
        })),
        skipDuplicates: true,
      }),
      db.inAppNotification.deleteMany({
        where: { id: { in: old.map((r) => r.id) } },
      }),
    ]);

    const outboxPurged = await this.purgeDoneOutbox(cutoff);
    return { archived: old.length, outboxPurged };
  }

  private async purgeDoneOutbox(cutoff: Date): Promise<number> {
    const result = await this.client().notificationOutbox.deleteMany({
      where: {
        status: 'DONE',
        createdAt: { lt: cutoff },
      },
    });
    return result.count;
  }
}
