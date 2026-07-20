import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { MemoryStore } from '../../infra/memory/memory.store';
import { NotificationPrismaStore } from './persistence/notification-prisma.store';

const DEFAULT_TTL_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Phase 3: archive in-app notifications older than NOTIFICATION_TTL_DAYS (default 90).
 * Runs on an interval when Prisma persistence is active; also works on MemoryStore for tests.
 */
@Injectable()
export class NotificationArchiveService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationArchiveService.name);
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly store: MemoryStore,
    @Optional() private readonly prismaStore?: NotificationPrismaStore,
  ) {}

  async onModuleInit(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    const hours = Number(process.env.NOTIFICATION_ARCHIVE_INTERVAL_HOURS ?? 24);
    if (!Number.isFinite(hours) || hours <= 0) return;

    // Kick once shortly after boot, then on interval.
    setTimeout(() => {
      void this.runArchive().catch((err) =>
        this.logger.warn(`notification.archive boot run failed: ${(err as Error).message}`),
      );
    }, 15_000).unref?.();

    this.timer = setInterval(() => {
      void this.runArchive().catch((err) =>
        this.logger.warn(`notification.archive failed: ${(err as Error).message}`),
      );
    }, hours * 60 * 60 * 1000);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  ttlDays(): number {
    const n = Number(process.env.NOTIFICATION_TTL_DAYS ?? DEFAULT_TTL_DAYS);
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_TTL_DAYS;
  }

  async runArchive(): Promise<{ archived: number; outboxPurged: number }> {
    const cutoff = new Date(Date.now() - this.ttlDays() * DAY_MS);

    if (this.prismaStore?.active()) {
      let totalArchived = 0;
      let totalPurged = 0;
      // Batch until drained (max 20 batches / run).
      for (let i = 0; i < 20; i += 1) {
        const { archived, outboxPurged } = await this.prismaStore.archiveOlderThan(cutoff);
        totalArchived += archived;
        totalPurged += outboxPurged;
        if (archived === 0) break;
      }
      if (totalArchived || totalPurged) {
        this.logger.log(
          `notification.archive archived=${totalArchived} outboxPurged=${totalPurged} ttlDays=${this.ttlDays()}`,
        );
      }
      return { archived: totalArchived, outboxPurged: totalPurged };
    }

    return this.archiveMemory(cutoff);
  }

  private archiveMemory(cutoff: Date): { archived: number; outboxPurged: number } {
    const keep: typeof this.store.inAppNotifications = [];
    let archived = 0;
    for (const row of this.store.inAppNotifications) {
      if (row.createdAt < cutoff) {
        archived += 1;
      } else {
        keep.push(row);
      }
    }
    this.store.inAppNotifications = keep;

    const before = this.store.notificationOutbox.length;
    this.store.notificationOutbox = this.store.notificationOutbox.filter(
      (o) => !(o.status === 'DONE' && o.createdAt < cutoff),
    );
    const outboxPurged = before - this.store.notificationOutbox.length;
    return { archived, outboxPurged };
  }
}
