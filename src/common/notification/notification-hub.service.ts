import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { MemoryStore } from '../../infra/memory/memory.store';
import { MailQueueService } from '../mail/mail.processor';
import { BullmqDualHost } from '../queue/bullmq-dual.host';
import { NOTIFICATION_DISPATCH_QUEUE } from '../queue/queue-backend';
import { NotificationRealtimeService } from './notification-realtime.service';
import { NotificationPrismaStore } from './persistence/notification-prisma.store';
import {
  newInAppId,
  newOutboxId,
  type NotificationDispatchJob,
  type PublishNotificationInput,
} from './notification.types';

const DEFAULT_MAX_ATTEMPTS = 5;

@Injectable()
export class NotificationHubService
  extends BullmqDualHost<NotificationDispatchJob>
  implements OnModuleInit, OnModuleDestroy
{
  private readonly hubLogger = new Logger(NotificationHubService.name);
  private retryTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly store: MemoryStore,
    private readonly mail: MailQueueService,
    private readonly realtime: NotificationRealtimeService,
    @Optional() private readonly prismaStore?: NotificationPrismaStore,
  ) {
    super(NOTIFICATION_DISPATCH_QUEUE, NotificationHubService.name);
  }

  async onModuleInit(): Promise<void> {
    await this.maybeInitFromEnv();
    if (process.env.NODE_ENV === 'test') return;
    if (!this.usePrisma()) return;

    const minutes = Number(process.env.NOTIFICATION_OUTBOX_RETRY_MINUTES ?? 5);
    if (!Number.isFinite(minutes) || minutes <= 0) return;
    this.retryTimer = setInterval(() => {
      void this.retryFailed().catch((err) =>
        this.hubLogger.warn(`notification.outbox.retry failed: ${(err as Error).message}`),
      );
    }, minutes * 60 * 1000);
    this.retryTimer.unref?.();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.retryTimer) clearInterval(this.retryTimer);
    this.retryTimer = null;
    await this.cleanup();
  }

  private usePrisma(): boolean {
    return this.prismaStore?.active() === true;
  }

  private maxAttempts(): number {
    const n = Number(process.env.NOTIFICATION_OUTBOX_MAX_ATTEMPTS ?? DEFAULT_MAX_ATTEMPTS);
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_ATTEMPTS;
  }

  /**
   * Persist outbox row then dispatch async (BullMQ or inline memory).
   * Callers return immediately; fan-out happens in handle().
   */
  async publish(input: PublishNotificationInput): Promise<{ outboxId: string }> {
    const channels = {
      mail: input.channels?.mail !== false,
      inApp: input.channels?.inApp !== false,
      realtime: input.channels?.realtime !== false,
    };
    const audience = input.audience ?? 'admin';
    const title = input.title ?? this.defaultTitle(input.event);
    const body = input.body ?? this.defaultBody(input.event, input.payload);

    const outboxId = newOutboxId();
    const row = {
      id: outboxId,
      event: input.event,
      payload: { ...input.payload, title, body },
      audience,
      userId: audience === 'user' ? (input.userId ?? null) : null,
      channels,
      status: 'PENDING' as const,
      error: null,
      attempts: 0,
      createdAt: new Date(),
      processedAt: null,
    };

    if (this.usePrisma()) {
      await this.prismaStore!.createOutbox(row);
    } else {
      this.store.notificationOutbox.push(row);
    }
    this.hubLogger.debug(`notification.outbox event=${input.event} id=${outboxId}`);

    if (this.backend === 'bullmq' && this.isBullmqActive()) {
      await this.dispatchAsync('notification.dispatch', { outboxId });
    } else {
      await this.handle({ outboxId });
    }
    return { outboxId };
  }

  /** Re-dispatch FAILED / stuck PENDING outbox rows (Prisma). */
  async retryFailed(): Promise<{ retried: number }> {
    if (!this.usePrisma()) return { retried: 0 };
    const rows = await this.prismaStore!.listRetryableOutbox(this.maxAttempts());
    let retried = 0;
    for (const row of rows) {
      if (row.status === 'DONE') continue;
      if (this.backend === 'bullmq' && this.isBullmqActive()) {
        await this.dispatchAsync('notification.dispatch', { outboxId: row.id });
      } else {
        await this.handle({ outboxId: row.id });
      }
      retried += 1;
    }
    if (retried) this.hubLogger.log(`notification.outbox.retry retried=${retried}`);
    return { retried };
  }

  protected async handle(data: NotificationDispatchJob): Promise<void> {
    const row = this.usePrisma()
      ? await this.prismaStore!.getOutbox(data.outboxId)
      : this.store.notificationOutbox.find((r) => r.id === data.outboxId) ?? null;
    if (!row) return;
    if (row.status === 'DONE') return;
    if (row.attempts >= this.maxAttempts()) {
      await this.setOutbox(row.id, {
        status: 'FAILED',
        error: row.error ?? 'MAX_ATTEMPTS',
        processedAt: new Date(),
      });
      return;
    }

    const attempts = row.attempts + 1;
    await this.setOutbox(row.id, { status: 'PROCESSING', attempts, error: null });

    try {
      const title = String(row.payload.title ?? this.defaultTitle(row.event));
      const body = String(row.payload.body ?? this.defaultBody(row.event, row.payload));
      const createdAt = new Date().toISOString();

      if (row.audience === 'admin') {
        const admins = await this.resolveAdminRecipients();

        if (row.channels.mail) {
          for (const a of admins) {
            if (!a.email) continue;
            await this.mail.enqueue({
              type: this.mailTypeForEvent(row.event),
              to: a.email,
              payload: row.payload,
            });
          }
        }

        if (row.channels.inApp) {
          for (const a of admins) {
            if (!a.userId) continue;
            await this.appendInApp({
              id: newInAppId(),
              userId: a.userId,
              outboxId: row.id,
              event: row.event,
              title,
              body,
              payload: row.payload,
              readAt: null,
              createdAt: new Date(),
            });
          }
        }

        if (row.channels.realtime) {
          this.realtime.publishToAdmins({
            id: row.id,
            event: row.event,
            title,
            body,
            payload: row.payload,
            createdAt,
          });
          for (const a of admins) {
            if (!a.userId) continue;
            this.realtime.publishToUser(a.userId, {
              id: row.id,
              event: row.event,
              title,
              body,
              payload: row.payload,
              createdAt,
            });
          }
        }
      } else if (row.userId) {
        const email = await this.resolveUserEmail(row.userId, row.payload);

        if (row.channels.mail && email) {
          await this.mail.enqueue({
            type: this.mailTypeForEvent(row.event),
            to: email,
            payload: row.payload,
          });
        }
        if (row.channels.inApp) {
          await this.appendInApp({
            id: newInAppId(),
            userId: row.userId,
            outboxId: row.id,
            event: row.event,
            title,
            body,
            payload: row.payload,
            readAt: null,
            createdAt: new Date(),
          });
        }
        if (row.channels.realtime) {
          this.realtime.publishToUser(row.userId, {
            id: row.id,
            event: row.event,
            title,
            body,
            payload: row.payload,
            createdAt,
          });
        }
      }

      await this.setOutbox(row.id, { status: 'DONE', processedAt: new Date(), error: null });
    } catch (err) {
      await this.setOutbox(row.id, {
        status: 'FAILED',
        error: (err as Error).message,
        processedAt: new Date(),
      });
      throw err;
    }
  }

  async listForUser(userId: string, opts?: { unreadOnly?: boolean; limit?: number }) {
    if (this.usePrisma()) {
      return this.prismaStore!.listInApp(userId, opts);
    }
    const limit = opts?.limit ?? 50;
    return this.store.inAppNotifications
      .filter((n) => n.userId === userId)
      .filter((n) => (opts?.unreadOnly ? !n.readAt : true))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit);
  }

  async markRead(userId: string, notificationId: string): Promise<boolean> {
    if (this.usePrisma()) {
      return this.prismaStore!.markRead(userId, notificationId);
    }
    const n = this.store.inAppNotifications.find(
      (x) => x.id === notificationId && x.userId === userId,
    );
    if (!n) return false;
    n.readAt = n.readAt ?? new Date();
    return true;
  }

  async markAllRead(userId: string): Promise<number> {
    if (this.usePrisma()) {
      return this.prismaStore!.markAllRead(userId);
    }
    let n = 0;
    for (const row of this.store.inAppNotifications) {
      if (row.userId !== userId || row.readAt) continue;
      row.readAt = new Date();
      n += 1;
    }
    return n;
  }

  private async setOutbox(
    id: string,
    patch: Partial<{
      status: 'PENDING' | 'PROCESSING' | 'DONE' | 'FAILED';
      error: string | null;
      attempts: number;
      processedAt: Date | null;
    }>,
  ): Promise<void> {
    if (this.usePrisma()) {
      await this.prismaStore!.updateOutbox(id, patch);
      return;
    }
    const row = this.store.notificationOutbox.find((r) => r.id === id);
    if (!row) return;
    if (patch.status != null) row.status = patch.status;
    if (patch.error !== undefined) row.error = patch.error;
    if (patch.attempts != null) row.attempts = patch.attempts;
    if (patch.processedAt !== undefined) row.processedAt = patch.processedAt;
  }

  private async appendInApp(row: {
    id: string;
    userId: string;
    outboxId?: string | null;
    event: string;
    title: string;
    body: string;
    payload: Record<string, unknown>;
    readAt: Date | null;
    createdAt: Date;
  }): Promise<void> {
    if (this.usePrisma()) {
      await this.prismaStore!.createInApp(row);
      return;
    }
    if (
      row.outboxId &&
      this.store.inAppNotifications.some(
        (n) => n.userId === row.userId && n.outboxId === row.outboxId,
      )
    ) {
      return;
    }
    this.store.inAppNotifications.push(row);
  }

  private async resolveUserEmail(
    userId: string,
    payload: Record<string, unknown>,
  ): Promise<string> {
    if (this.usePrisma()) {
      const fromDb = await this.prismaStore!.findUserEmail(userId);
      if (fromDb) return fromDb;
    }
    const user = this.store.users.get(userId);
    if (user?.email) return user.email.toLowerCase();
    return typeof payload.to === 'string' ? payload.to.trim().toLowerCase() : '';
  }

  private async resolveAdminRecipients(): Promise<
    Array<{ userId: string | null; email: string }>
  > {
    const fromEnv = (process.env.ADMIN_NOTIFY_EMAIL ?? process.env.SEED_ADMIN_EMAIL ?? '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);

    const byEmail = new Map<string, { userId: string | null; email: string }>();
    for (const email of fromEnv) {
      byEmail.set(email, { userId: null, email });
    }

    if (this.usePrisma()) {
      const fromDb = await this.prismaStore!.findAdminRecipients();
      for (const a of fromDb) {
        byEmail.set(a.email, a);
      }
    } else {
      const adminRoleIds = new Set(
        [...this.store.roles.values()]
          .filter((r) => r.code === 'ADMIN' || r.code === 'SUPER_ADMIN')
          .map((r) => r.id),
      );
      for (const key of this.store.userRoles) {
        const [userId, roleId] = key.split(':');
        if (!adminRoleIds.has(roleId)) continue;
        const user = this.store.users.get(userId);
        if (!user?.email) continue;
        const email = user.email.toLowerCase();
        byEmail.set(email, { userId, email });
      }
    }

    const list = [...byEmail.values()];
    if (list.length === 0) {
      return [{ userId: null, email: 'admin@example.com' }];
    }
    return list;
  }

  private mailTypeForEvent(
    event: string,
  ):
    | 'SHOP_APPLICATION_NEW'
    | 'SHOP_APPROVED'
    | 'SHOP_REJECTED'
    | 'SHOP_VIOLATION'
    | 'ACCOUNT_UNLOCKED' {
    switch (event) {
      case 'shop.application.submitted':
        return 'SHOP_APPLICATION_NEW';
      case 'shop.approved':
        return 'SHOP_APPROVED';
      case 'shop.rejected':
        return 'SHOP_REJECTED';
      case 'shop.violation_locked':
        return 'SHOP_VIOLATION';
      default:
        return 'ACCOUNT_UNLOCKED';
    }
  }

  private defaultTitle(event: string): string {
    switch (event) {
      case 'shop.application.submitted':
        return 'New shop application';
      case 'shop.approved':
        return 'Shop approved';
      case 'shop.rejected':
        return 'Shop rejected';
      case 'shop.violation_locked':
        return 'Shop locked for violation';
      default:
        return 'Notification';
    }
  }

  private defaultBody(event: string, payload: Record<string, unknown>): string {
    switch (event) {
      case 'shop.application.submitted': {
        const name = String(payload.shopName ?? 'a shop');
        return `Shop “${name}” is waiting for review.`;
      }
      case 'shop.approved':
        return 'Your shop application was approved. You can start selling.';
      case 'shop.rejected': {
        const reason = String(payload.reason ?? 'Please review and resubmit.');
        return `Your shop application was rejected. Reason: ${reason}`;
      }
      case 'shop.violation_locked': {
        const reason = String(payload.reason ?? 'Policy violation');
        return `Your shop was locked. Reason: ${reason}. Please contact an administrator.`;
      }
      default:
        return 'You have a new update.';
    }
  }
}
