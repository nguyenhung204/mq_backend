import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { EntityManager, In, IsNull, Repository } from 'typeorm';
import {
  BackupAlreadyInProgressException,
  BackupNotFoundException,
  BackupPartialUnsupportedException,
} from '../../common/errors/domain.exceptions';
import { taipeiDayStart } from '../../common/taipei-date';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { SETTLEMENT_IANA_TZ } from '../commission/settlement-time';
import { StorageService } from '../../infra/storage/storage.service';
import { CreateBackupDto } from './dto/create-backup.dto';
import { Backup, BackupStatus, BackupType } from './entities/backup.entity';

export const DB_BACKUP_QUEUE = 'db-backup';
export const DB_BACKUP_JOB = 'full-backup';

/** createdBy of backups made by the scheduler (no real user; there is no FK on created_by). */
export const SYSTEM_BACKUP_ACTOR_ID = '00000000-0000-0000-0000-000000000000';
/** R6: how many successful scheduled backups are kept. */
export const SCHEDULED_BACKUPS_KEPT = 7;
/** Advisory-lock key serialising the scheduled run across app instances. */
const SCHEDULED_BACKUP_LOCK_KEY = 5_432_023;

/** BACKUP_DAILY_ENABLED: only an explicit true/1/on/yes turns the schedule on (default off). */
export function isDailyBackupEnabled(raw = process.env.BACKUP_DAILY_ENABLED): boolean {
  return ['true', '1', 'on', 'yes'].includes((raw ?? '').trim().toLowerCase());
}

/** A QUEUED/RUNNING backup older than this is treated as dead (worker crash) and no longer blocks new ones. */
export const DEFAULT_BACKUP_RUNNING_TIMEOUT_HOURS = 6;

let warnedTimeout = false;

/**
 * BACKUP_RUNNING_TIMEOUT_HOURS in milliseconds. Must be a number >= 1 (a smaller or
 * non-numeric value would reap healthy backups): anything else falls back to 6 h and is
 * reported once through `warn`.
 */
export function backupRunningTimeoutMs(
  raw = process.env.BACKUP_RUNNING_TIMEOUT_HOURS,
  warn: (msg: string) => void = (m) => console.warn(m),
): number {
  const text = (raw ?? '').trim();
  if (text === '') return DEFAULT_BACKUP_RUNNING_TIMEOUT_HOURS * 3_600_000;
  const n = Number(text);
  if (Number.isFinite(n) && n >= 1) return n * 3_600_000;
  if (!warnedTimeout) {
    warnedTimeout = true;
    warn(
      `BACKUP_RUNNING_TIMEOUT_HOURS=${JSON.stringify(text)} is not a number >= 1; using ${DEFAULT_BACKUP_RUNNING_TIMEOUT_HOURS} h`,
    );
  }
  return DEFAULT_BACKUP_RUNNING_TIMEOUT_HOURS * 3_600_000;
}

/** Test hook: forget that the invalid-timeout warning was already printed. */
export function resetBackupTimeoutWarning(): void {
  warnedTimeout = false;
}

/** The statuses in which a backup row may still be written by its worker. */
const ACTIVE_STATUSES = [BackupStatus.QUEUED, BackupStatus.RUNNING];

/** The backup row is no longer QUEUED/RUNNING (reaped as stuck, or finished): its worker must stop. */
export class BackupNotActiveError extends Error {
  constructor(id: string) {
    super(`Backup ${id} is no longer active`);
    this.name = 'BackupNotActiveError';
  }
}

export type ScheduledBackupResult =
  | { status: 'DISABLED' }
  | { status: 'SKIPPED_ACTIVE' | 'SKIPPED_ALREADY_TODAY' }
  | { status: 'QUEUED'; backupId: string };

@Injectable()
export class BackupsService {
  /** Advisory-lock key of the scheduled run (a test seam: concurrent test processes on one database use their own). */
  scheduledLockKey = SCHEDULED_BACKUP_LOCK_KEY;

  constructor(
    @InjectRepository(Backup)
    private readonly backups: Repository<Backup>,
    @InjectQueue(DB_BACKUP_QUEUE)
    private readonly queue: Queue<{ backupId: string }>,
    private readonly storage: StorageService,
    private readonly audit: AuditLogger,
  ) {}

  async create(actorId: string, dto: CreateBackupDto): Promise<Backup> {
    if (dto.backupType !== BackupType.FULL) {
      throw new BackupPartialUnsupportedException();
    }

    const active = await this.activeBackup(this.backups);
    if (active) {
      throw new BackupAlreadyInProgressException(active);
    }

    const backup = this.backups.create({
      backupType: BackupType.FULL,
      status: BackupStatus.QUEUED,
      progress: 0,
      createdBy: actorId,
    });
    await this.backups.save(backup);

    try {
      await this.queue.add(DB_BACKUP_JOB, { backupId: backup.id });
    } catch (err) {
      backup.status = BackupStatus.FAILED;
      backup.error = this.errorMessage(err);
      backup.finishedAt = new Date();
      await this.backups.save(backup);
      throw err;
    }

    this.audit.info({
      action: 'admin.backup.created',
      actorId,
      resourceType: 'backup',
      resourceId: backup.id,
      meta: { backupType: backup.backupType },
    });
    return backup;
  }

  /** 23:00 Asia/Taipei every day (R6). Does nothing unless BACKUP_DAILY_ENABLED is on. */
  @Cron('0 23 * * *', { timeZone: SETTLEMENT_IANA_TZ })
  async runScheduledBackup(): Promise<void> {
    await this.createScheduled(new Date());
  }

  /**
   * The QUEUED/RUNNING backup that really blocks a new one. A row stuck longer than the
   * timeout (worker crashed mid-run) is marked FAILED with a note, logged at warn, and
   * skipped, so one crash cannot disable manual and scheduled backups for good.
   */
  private async activeBackup(repo: Repository<Backup>, now = new Date()): Promise<Backup | null> {
    const timeout = backupRunningTimeoutMs();
    const cutoff = new Date(now.getTime() - timeout);
    let last: Backup | null = null;
    for (let i = 0; i < 20; i += 1) {
      const active = await repo.findOne({
        where: [{ status: BackupStatus.QUEUED }, { status: BackupStatus.RUNNING }],
        order: { createdAt: 'DESC' },
      });
      if (!active) return null;
      last = active;
      const since = (active.startedAt ?? active.createdAt).getTime();
      if (now.getTime() - since <= timeout) return active;
      const previous = active.status;
      const error = `Marked failed: stuck in ${previous} for more than ${timeout / 3_600_000} h (worker presumed dead)`;
      // atomic: only while the row is STILL active and STILL stale at write time, so a backup that
      // finished (SUCCESS) or restarted between the read and this write is never overwritten
      const res = await repo
        .createQueryBuilder()
        .update(Backup)
        .set({ status: BackupStatus.FAILED, error, finishedAt: now })
        .where('id = :id', { id: active.id })
        .andWhere('status IN (:...active)', { active: ACTIVE_STATUSES })
        .andWhere('COALESCE(started_at, created_at) < :cutoff', { cutoff })
        .execute();
      if ((res.affected ?? 0) > 0) {
        this.audit.warn({
          action: 'admin.backup.stale_marked_failed',
          resourceType: 'backup',
          resourceId: active.id,
          reason: error,
          meta: { previousStatus: previous },
        });
      }
    }
    return last;
  }

  /**
   * Queue the daily backup with the system actor. Skips when a backup is already
   * queued/running, or when a scheduled backup was already created on this Taipei
   * day (a second app instance or a re-run cannot add another). The decision is
   * taken under an advisory transaction lock so two instances cannot both enqueue.
   */
  async createScheduled(now: Date): Promise<ScheduledBackupResult> {
    if (!isDailyBackupEnabled()) return { status: 'DISABLED' };

    const outcome = await this.backups.manager.transaction(
      async (manager: EntityManager) => {
        const [lock] = (await manager.query(
          'SELECT pg_try_advisory_xact_lock($1) AS locked',
          [this.scheduledLockKey],
        )) as Array<{ locked: boolean }>;
        if (!lock?.locked) return { status: 'SKIPPED_ACTIVE' as const };

        const repo = manager.getRepository(Backup);
        const active = await this.activeBackup(repo, now);
        if (active) return { status: 'SKIPPED_ACTIVE' as const, activeId: active.id };

        const today = await repo
          .createQueryBuilder('b')
          .where('b.scheduled = true')
          .andWhere('b.created_at >= :dayStart', { dayStart: taipeiDayStart(now) })
          .getCount();
        if (today > 0) return { status: 'SKIPPED_ALREADY_TODAY' as const };

        const backup = await repo.save(
          repo.create({
            backupType: BackupType.FULL,
            status: BackupStatus.QUEUED,
            progress: 0,
            createdBy: SYSTEM_BACKUP_ACTOR_ID,
            scheduled: true,
          }),
        );
        return { status: 'QUEUED' as const, backup };
      },
    );

    if (outcome.status !== 'QUEUED') {
      this.audit.info({
        action: 'admin.backup.scheduled_skipped',
        resourceType: 'backup',
        reason: outcome.status,
        meta: 'activeId' in outcome ? { activeId: outcome.activeId } : undefined,
      });
      return { status: outcome.status };
    }

    const backup = outcome.backup;
    try {
      await this.queue.add(DB_BACKUP_JOB, { backupId: backup.id });
    } catch (err) {
      backup.status = BackupStatus.FAILED;
      backup.error = this.errorMessage(err);
      backup.finishedAt = new Date();
      await this.backups.save(backup);
      this.audit.error({
        action: 'admin.backup.failed',
        resourceType: 'backup',
        resourceId: backup.id,
        reason: backup.error,
        err,
      });
      return { status: 'QUEUED', backupId: backup.id };
    }
    this.audit.info({
      action: 'admin.backup.created',
      resourceType: 'backup',
      resourceId: backup.id,
      meta: { backupType: backup.backupType, scheduled: true },
    });
    return { status: 'QUEUED', backupId: backup.id };
  }

  /**
   * Keep the newest SCHEDULED_BACKUPS_KEPT successful scheduled backups (whose file
   * is still stored) and delete the stored file of every older one; the row stays as
   * history with prunedAt set. Manual backups (scheduled = false) are never touched.
   * A file that cannot be deleted keeps its row unpruned so the next run retries it.
   */
  async pruneScheduledBackups(now = new Date()): Promise<{ pruned: number; failed: number }> {
    const live = await this.backups.find({
      where: { scheduled: true, status: BackupStatus.SUCCESS, prunedAt: IsNull() },
      order: { createdAt: 'DESC' },
    });
    let pruned = 0;
    let failed = 0;
    for (const old of live.slice(SCHEDULED_BACKUPS_KEPT)) {
      try {
        if (old.storageKey) await this.storage.deleteObject(old.storageKey);
        const key = old.storageKey;
        old.storageKey = null;
        old.prunedAt = now;
        await this.backups.save(old);
        pruned += 1;
        this.audit.info({
          action: 'admin.backup.pruned',
          resourceType: 'backup',
          resourceId: old.id,
          meta: { storageKey: key },
        });
      } catch (err) {
        failed += 1;
        this.audit.error({
          action: 'admin.backup.prune_failed',
          resourceType: 'backup',
          resourceId: old.id,
          reason: 'Failed to delete the stored file of an old scheduled backup; will retry',
          err,
        });
      }
    }
    return { pruned, failed };
  }

  async list(): Promise<Backup[]> {
    return this.backups.find({ order: { createdAt: 'DESC' } });
  }

  async get(id: string): Promise<Backup> {
    const backup = await this.backups.findOneBy({ id });
    if (!backup) {
      throw new BackupNotFoundException();
    }
    return backup;
  }

  async getDownload(actorId: string, id: string) {
    const backup = await this.get(id);
    if (backup.status !== BackupStatus.SUCCESS || !backup.storageKey) {
      throw new BackupNotFoundException();
    }
    const stream = await this.storage.getObjectStream(backup.storageKey);
    this.audit.info({
      action: 'admin.backup.downloaded',
      actorId,
      resourceType: 'backup',
      resourceId: backup.id,
    });
    return { backup, stream };
  }

  /** Progress only moves while the row is still active; a FAILED/SUCCESS row is never touched. */
  async updateProgress(
    id: string,
    progress: number,
    status?: BackupStatus,
  ): Promise<void> {
    await this.backups.update(
      { id, status: In(ACTIVE_STATUSES) },
      { progress, ...(status ? { status } : {}) },
    );
  }

  /**
   * QUEUED/RUNNING -> RUNNING. Throws BackupNotActiveError when the row is no longer active
   * (for example reaped as stuck): a FAILED row is never revived and its worker must stop.
   */
  async markRunning(id: string, postgresVersion: string | null): Promise<Backup> {
    const res = await this.backups.update(
      { id, status: In(ACTIVE_STATUSES) },
      {
        status: BackupStatus.RUNNING,
        progress: 10,
        startedAt: new Date(),
        postgresVersion,
        error: null,
      },
    );
    if (!res || (res.affected ?? 0) === 0) throw new BackupNotActiveError(id);
    const backup = await this.get(id);
    this.audit.info({
      action: 'admin.backup.started',
      actorId: this.actorOf(backup),
      resourceType: 'backup',
      resourceId: backup.id,
    });
    return backup;
  }

  /**
   * RUNNING -> SUCCESS, only while the row is still active. Returns false (and writes
   * nothing) when it was reaped or already finished: the caller must then delete the
   * object it uploaded.
   */
  async markSuccess(
    id: string,
    values: Pick<Backup, 'storageKey' | 'fileName' | 'fileSize' | 'checksum'>,
  ): Promise<boolean> {
    const res = await this.backups.update(
      { id, status: In(ACTIVE_STATUSES) },
      { ...values, status: BackupStatus.SUCCESS, progress: 100, finishedAt: new Date(), error: null },
    );
    if (!res || (res.affected ?? 0) === 0) {
      this.audit.warn({
        action: 'admin.backup.late_result_ignored',
        resourceType: 'backup',
        resourceId: id,
        reason: 'Backup finished after its row was already closed (stuck-timeout); result discarded',
      });
      return false;
    }
    const backup = await this.get(id);
    this.audit.info({
      action: 'admin.backup.completed',
      actorId: this.actorOf(backup),
      resourceType: 'backup',
      resourceId: backup.id,
      meta: { fileSize: backup.fileSize, checksum: backup.checksum },
    });
    if (backup.scheduled) {
      // a failed prune must never turn a good backup into a failure
      try {
        await this.pruneScheduledBackups();
      } catch (err) {
        this.audit.error({
          action: 'admin.backup.prune_failed',
          resourceType: 'backup',
          reason: 'Pruning old scheduled backups failed',
          err,
        });
      }
    }
    return true;
  }

  /** QUEUED/RUNNING -> FAILED only; a closed row keeps its state. */
  async markFailed(id: string, err: unknown): Promise<void> {
    const error = this.errorMessage(err);
    const res = await this.backups.update(
      { id, status: In(ACTIVE_STATUSES) },
      { status: BackupStatus.FAILED, finishedAt: new Date(), error },
    );
    if (!res || (res.affected ?? 0) === 0) return;
    const backup = await this.get(id);
    this.audit.error({
      action: 'admin.backup.failed',
      actorId: this.actorOf(backup),
      resourceType: 'backup',
      resourceId: backup.id,
      reason: error,
      err,
    });
  }

  /** Real user for manual backups; none for the scheduler (audit shows no actor). */
  private actorOf(backup: Backup): string | undefined {
    return backup.scheduled ? undefined : backup.createdBy;
  }

  private errorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }
}
