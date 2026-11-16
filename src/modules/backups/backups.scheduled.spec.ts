import 'reflect-metadata';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';
import { Backup, BackupStatus, BackupType } from './entities/backup.entity';
import {
  BackupNotActiveError,
  backupRunningTimeoutMs,
  resetBackupTimeoutWarning,
  BackupsService,
  isDailyBackupEnabled,
  SCHEDULED_BACKUPS_KEPT,
  SYSTEM_BACKUP_ACTOR_ID,
} from './backups.service';

/** R6: daily 23:00 Asia/Taipei backup with a system actor, keep 7 scheduled, never prune manual ones. */
const ENV_KEY = 'BACKUP_DAILY_ENABLED';
const savedEnv = process.env[ENV_KEY];

type Row = Partial<Backup> & { id: string };

function setup(seed: Row[] = []) {
  const rows: Row[] = seed.map((r) => ({ ...r }));
  const state = { lockGranted: true, seq: 0, deleted: [] as string[], deleteFails: new Set<string>() };
  const repo = {
    find: jest.fn(async (opts: { where: { scheduled: boolean; status: BackupStatus }; order: unknown }) =>
      rows
        .filter((r) => r.scheduled === opts.where.scheduled && r.status === opts.where.status && !r.prunedAt)
        .sort((a, b) => (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime()),
    ),
    findOne: jest.fn(async () => rows.find((r) => r.status === BackupStatus.QUEUED || r.status === BackupStatus.RUNNING) ?? null),
    findOneBy: jest.fn(async ({ id }: { id: string }) => rows.find((r) => r.id === id) ?? null),
    create: jest.fn((v: Partial<Backup>) => ({ ...v })),
    save: jest.fn(async (v: Row) => {
      if (!v.id) {
        state.seq += 1;
        v.id = `new-${state.seq}`;
        v.createdAt = v.createdAt ?? new Date(Date.now());
        rows.push(v);
      } else {
        const i = rows.findIndex((r) => r.id === v.id);
        if (i >= 0) rows[i] = v;
      }
      return v;
    }),
    // conditional write: only while the row's status is in the criteria's In(...) list
    update: jest.fn(async (crit: { id: string; status?: { value: BackupStatus[] } }, vals: Partial<Backup>) => {
      const row = rows.find((r) => r.id === crit.id);
      const ok = !!row && (!crit.status || crit.status.value.includes(row.status as BackupStatus));
      if (ok) Object.assign(row, vals);
      return { affected: ok ? 1 : 0 };
    }),
    createQueryBuilder: jest.fn(() => {
      const q: {
        p: { dayStart?: Date };
        upd: { id?: string; active?: BackupStatus[]; cutoff?: Date; set?: Partial<Backup> };
        [k: string]: unknown;
      } = { p: {}, upd: {} };
      q.update = jest.fn(() => q);
      q.set = jest.fn((v: Partial<Backup>) => ((q.upd.set = v), q));
      q.where = jest.fn((_s: string, p?: { id?: string }) => ((q.upd.id = p?.id), q));
      q.andWhere = jest.fn((_s: string, p: { dayStart?: Date; active?: BackupStatus[]; cutoff?: Date }) => {
        if (p.dayStart) q.p = p as { dayStart: Date };
        if (p.active) q.upd.active = p.active;
        if (p.cutoff) q.upd.cutoff = p.cutoff;
        return q;
      });
      q.getCount = jest.fn(async () =>
        rows.filter((r) => r.scheduled && (r.createdAt as Date).getTime() >= (q.p.dayStart as Date).getTime()).length,
      );
      // atomic conditional UPDATE of the stuck-row reaper: still active AND still stale at write time
      q.execute = jest.fn(async () => {
        const row = rows.find((r) => r.id === q.upd.id);
        const since = row ? (row.startedAt ?? row.createdAt) : undefined;
        const ok =
          row &&
          q.upd.active?.includes(row.status as BackupStatus) &&
          since &&
          q.upd.cutoff &&
          since.getTime() < q.upd.cutoff.getTime();
        if (ok) Object.assign(row, q.upd.set);
        return { affected: ok ? 1 : 0 };
      });
      return q;
    }),
    manager: {
      transaction: jest.fn(async (fn: (m: unknown) => unknown) =>
        fn({
          query: jest.fn(async () => [{ locked: state.lockGranted }]),
          getRepository: () => repo,
        }),
      ),
    },
  };
  const queue = { add: jest.fn() };
  const storage = { deleteObject: jest.fn() };
  const audit = { info: jest.fn(), error: jest.fn(), warn: jest.fn() };
  const service = new BackupsService(repo as never, queue as never, storage as never, audit as never);
  return { rows, repo, queue, storage, audit, service, state };
}

const at = (iso: string) => new Date(iso);

describe('R6 scheduled backup', () => {
  beforeEach(() => {
    delete process.env[ENV_KEY];
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
    if (savedEnv === undefined) delete process.env[ENV_KEY];
    else process.env[ENV_KEY] = savedEnv;
  });

  describe('switch (INV9)', () => {
    it.each([
      [undefined, false], ['', false], ['false', false], ['0', false], ['off', false], ['no', false], ['  ', false], ['2', false],
      ['true', true], ['TRUE', true], ['1', true], ['on', true], ['yes', true], [' true ', true],
    ])('BACKUP_DAILY_ENABLED=%p -> %p', (raw, expected) => {
      expect(isDailyBackupEnabled(raw)).toBe(expected);
    });

    it('is off by default: nothing is read, written or queued', async () => {
      const s = setup();
      await expect(s.service.createScheduled(at('2026-11-15T15:00:00Z'))).resolves.toEqual({ status: 'DISABLED' });
      expect(s.repo.manager.transaction).not.toHaveBeenCalled();
      expect(s.queue.add).not.toHaveBeenCalled();
      expect(s.audit.info).not.toHaveBeenCalled();
    });
  });

  it('is scheduled at 23:00 Asia/Taipei every day', () => {
    const opts = Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, BackupsService.prototype.runScheduledBackup) as {
      cronTime: string;
      timeZone: string;
    };
    expect(opts.cronTime).toBe('0 23 * * *');
    expect(opts.timeZone).toBe('Asia/Taipei');
  });

  describe('createScheduled', () => {
    beforeEach(() => {
      process.env[ENV_KEY] = 'true';
    });

    it('queues a FULL backup flagged scheduled with the system actor and audits it without a user actor', async () => {
      const s = setup();
      const res = await s.service.createScheduled(at('2026-11-15T15:00:00Z'));
      expect(res).toMatchObject({ status: 'QUEUED' });
      expect(s.rows).toHaveLength(1);
      expect(s.rows[0]).toMatchObject({
        backupType: BackupType.FULL,
        status: BackupStatus.QUEUED,
        createdBy: SYSTEM_BACKUP_ACTOR_ID,
        scheduled: true,
        progress: 0,
      });
      expect(s.queue.add).toHaveBeenCalledWith('full-backup', { backupId: s.rows[0].id });
      const created = s.audit.info.mock.calls.map((c) => c[0]).find((a) => a.action === 'admin.backup.created');
      expect(created).toMatchObject({ meta: { scheduled: true } });
      expect(created.actorId).toBeUndefined();
    });

    describe('a stuck QUEUED/RUNNING row does not block backups forever', () => {
      const NOW = at('2026-11-15T15:00:00Z');
      const H = 3_600_000;
      it.each([BackupStatus.RUNNING, BackupStatus.QUEUED])(
        'a %s row older than 6 h is marked FAILED with a note, logged at warn, and the new backup is queued',
        async (status) => {
          const s = setup([
            { id: 'dead', status, scheduled: false, createdAt: new Date(NOW.getTime() - 7 * H), startedAt: new Date(NOW.getTime() - 6 * H - 1) },
          ]);
          await expect(s.service.createScheduled(NOW)).resolves.toMatchObject({ status: 'QUEUED' });
          expect(s.rows.find((r) => r.id === 'dead')).toMatchObject({ status: BackupStatus.FAILED, finishedAt: NOW });
          expect(s.rows.find((r) => r.id === 'dead')?.error).toMatch(/stuck in .* for more than 6 h/);
          expect(s.audit.warn).toHaveBeenCalledWith(
            expect.objectContaining({ action: 'admin.backup.stale_marked_failed', resourceId: 'dead' }),
          );
        },
      );

      it('F11/B4: a backup that finishes between the reaper read and its write is NOT overwritten with FAILED', async () => {
        const row = { id: 'late', status: BackupStatus.RUNNING, scheduled: false, createdAt: new Date(NOW.getTime() - 9 * H), startedAt: new Date(NOW.getTime() - 7 * H) };
        const s = setup([row]);
        // markSuccess lands right after the reaper's findOne
        const realFindOne = s.repo.findOne.getMockImplementation()!;
        s.repo.findOne.mockImplementationOnce(async (...a: unknown[]) => {
          const found = await (realFindOne as (...x: unknown[]) => Promise<Backup | null>)(...a);
          await s.service.markSuccess('late', { storageKey: 'backups/late.zip', fileName: 'l.zip', fileSize: '1', checksum: 'c' } as never);
          return found && { ...found, status: BackupStatus.RUNNING } as Backup;
        });
        await s.service.createScheduled(NOW);
        const final = s.rows.find((r) => r.id === 'late')!;
        expect(final.status).toBe(BackupStatus.SUCCESS);
        expect(final.storageKey).toBe('backups/late.zip');
        expect(final.error ?? null).toBeNull();
        expect(s.audit.warn).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'admin.backup.stale_marked_failed' }));
      });

      it('F12/B5: a reaped (FAILED) row is never revived by markRunning, and a late markSuccess/markFailed/updateProgress change nothing', async () => {
        const s = setup([{ id: 'dead', status: BackupStatus.RUNNING, scheduled: false, createdAt: new Date(NOW.getTime() - 9 * H), startedAt: new Date(NOW.getTime() - 7 * H) }]);
        await s.service.createScheduled(NOW); // reaps 'dead', queues a new one
        const dead = () => s.rows.find((r) => r.id === 'dead')!;
        expect(dead().status).toBe(BackupStatus.FAILED);
        await expect(s.service.markRunning('dead', '16')).rejects.toBeInstanceOf(BackupNotActiveError);
        await expect(
          s.service.markSuccess('dead', { storageKey: 'k', fileName: 'f', fileSize: '1', checksum: 'c' } as never),
        ).resolves.toBe(false);
        await s.service.markFailed('dead', new Error('late failure'));
        await s.service.updateProgress('dead', 90, BackupStatus.RUNNING);
        expect(dead()).toMatchObject({ status: BackupStatus.FAILED, finishedAt: NOW });
        expect(dead().error).toMatch(/Marked failed: stuck/);
        expect(dead().storageKey ?? null).toBeNull();
        expect(s.audit.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'admin.backup.late_result_ignored', resourceId: 'dead' }));
        // exactly one active row (the new backup)
        expect(s.rows.filter((r) => r.status === BackupStatus.QUEUED || r.status === BackupStatus.RUNNING)).toHaveLength(1);
      });

      it('markRunning / markSuccess / markFailed still work on an active row and move QUEUED -> RUNNING -> SUCCESS', async () => {
        const s = setup([{ id: 'ok', status: BackupStatus.QUEUED, scheduled: false, createdAt: NOW, createdBy: 'u1' }]);
        await s.service.markRunning('ok', '16.2');
        expect(s.rows[0]).toMatchObject({ status: BackupStatus.RUNNING, progress: 10, postgresVersion: '16.2' });
        await s.service.updateProgress('ok', 50);
        expect(s.rows[0].progress).toBe(50);
        await expect(s.service.markSuccess('ok', { storageKey: 'k', fileName: 'f', fileSize: '1', checksum: 'c' } as never)).resolves.toBe(true);
        expect(s.rows[0]).toMatchObject({ status: BackupStatus.SUCCESS, progress: 100, storageKey: 'k' });
        await s.service.markFailed('ok', new Error('too late')); // a finished row stays SUCCESS
        expect(s.rows[0].status).toBe(BackupStatus.SUCCESS);
      });

      it('exactly 6 h is still active (skipped); 1 ms more is stale', async () => {
        const row = { id: 'edge', status: BackupStatus.RUNNING, scheduled: false, createdAt: new Date(NOW.getTime() - 9 * H) };
        const keep = setup([{ ...row, startedAt: new Date(NOW.getTime() - 6 * H) }]);
        await expect(keep.service.createScheduled(NOW)).resolves.toEqual({ status: 'SKIPPED_ACTIVE' });
        expect(keep.audit.warn).not.toHaveBeenCalled();
        const stale = setup([{ ...row, startedAt: new Date(NOW.getTime() - 6 * H - 1) }]);
        await expect(stale.service.createScheduled(NOW)).resolves.toMatchObject({ status: 'QUEUED' });
      });

      it('a QUEUED row without startedAt is aged from its creation', async () => {
        const s = setup([{ id: 'q', status: BackupStatus.QUEUED, scheduled: false, createdAt: new Date(NOW.getTime() - 5 * H) }]);
        await expect(s.service.createScheduled(NOW)).resolves.toEqual({ status: 'SKIPPED_ACTIVE' });
      });

      it('a manual create is unblocked too', async () => {
        const s = setup([{ id: 'dead', status: BackupStatus.RUNNING, scheduled: false, createdAt: at('2020-01-01T00:00:00Z'), startedAt: at('2020-01-01T00:00:00Z') }]);
        const b = await s.service.create('admin-1', { backupType: BackupType.FULL } as never);
        expect(b.status).toBe(BackupStatus.QUEUED);
        expect(s.rows.find((r) => r.id === 'dead')?.status).toBe(BackupStatus.FAILED);
      });

      it('BACKUP_RUNNING_TIMEOUT_HOURS configures the timeout; junk falls back to 6 h', () => {
        const warn = jest.fn();
        resetBackupTimeoutWarning();
        expect(backupRunningTimeoutMs(undefined, warn)).toBe(6 * H);
        expect(backupRunningTimeoutMs('', warn)).toBe(6 * H);
        expect(backupRunningTimeoutMs('2', warn)).toBe(2 * H);
        expect(backupRunningTimeoutMs('1', warn)).toBe(H); // the floor itself is fine
        expect(warn).not.toHaveBeenCalled();
        // below 1 h or not a number: 6 h, one warning (not one per call)
        for (const junk of ['0.5', '1e-9', '0', '-3', 'abc', 'NaN', 'Infinity', '2h']) {
          expect(backupRunningTimeoutMs(junk, warn)).toBe(6 * H);
        }
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toMatch(/not a number >= 1/);
      });
    });

    it.each([BackupStatus.QUEUED, BackupStatus.RUNNING])('skips when a backup is already %s (manual or scheduled)', async (status) => {
      const s = setup([{ id: 'busy', status, scheduled: false, createdAt: at('2026-11-15T14:00:00Z') }]);
      await expect(s.service.createScheduled(at('2026-11-15T15:00:00Z'))).resolves.toEqual({ status: 'SKIPPED_ACTIVE' });
      expect(s.queue.add).not.toHaveBeenCalled();
      expect(s.rows).toHaveLength(1);
      expect(s.audit.info).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'admin.backup.scheduled_skipped', reason: 'SKIPPED_ACTIVE', meta: { activeId: 'busy' } }),
      );
    });

    it('skips when another instance holds the advisory lock', async () => {
      const s = setup();
      s.state.lockGranted = false;
      await expect(s.service.createScheduled(at('2026-11-15T15:00:00Z'))).resolves.toEqual({ status: 'SKIPPED_ACTIVE' });
      expect(s.rows).toHaveLength(0);
      expect(s.queue.add).not.toHaveBeenCalled();
    });

    it('creates at most one scheduled backup per Taipei day, and again the next day', async () => {
      const s = setup();
      jest.setSystemTime(at('2026-11-15T15:00:00Z')); // 23:00 Taipei, 15 Nov
      await s.service.runScheduledBackup();
      expect(s.rows).toHaveLength(1);
      s.rows[0].status = BackupStatus.SUCCESS;

      // 23:59 Taipei, same Taipei day (UTC still 15 Nov)
      jest.setSystemTime(at('2026-11-15T15:59:00Z'));
      await s.service.runScheduledBackup();
      expect(s.rows).toHaveLength(1);

      // the same instant is already 16 Nov UTC+0? no: 00:30 Taipei 16 Nov = 16:30Z 15 Nov -> new day
      jest.setSystemTime(at('2026-11-15T16:30:00Z'));
      await s.service.runScheduledBackup();
      expect(s.rows).toHaveLength(2);
      expect(s.queue.add).toHaveBeenCalledTimes(2);
    });

    it('a manual backup earlier the same day does not count as the daily one', async () => {
      const s = setup([{ id: 'm', status: BackupStatus.SUCCESS, scheduled: false, createdAt: at('2026-11-15T10:00:00Z') }]);
      await expect(s.service.createScheduled(at('2026-11-15T15:00:00Z'))).resolves.toMatchObject({ status: 'QUEUED' });
    });

    it('a failed scheduled run the same day is not retried (next day tries again)', async () => {
      const s = setup([{ id: 'f', status: BackupStatus.FAILED, scheduled: true, createdAt: at('2026-11-15T15:00:00Z') }]);
      await expect(s.service.createScheduled(at('2026-11-15T15:30:00Z'))).resolves.toEqual({ status: 'SKIPPED_ALREADY_TODAY' });
    });

    it('marks the row FAILED and audits when enqueueing fails; does not throw out of the cron', async () => {
      const s = setup();
      s.queue.add.mockRejectedValue(new Error('redis down'));
      await expect(s.service.createScheduled(at('2026-11-15T15:00:00Z'))).resolves.toMatchObject({ status: 'QUEUED' });
      expect(s.rows[0]).toMatchObject({ status: BackupStatus.FAILED, error: 'redis down' });
      expect(s.audit.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'admin.backup.failed' }));
    });
  });

  describe('prune (keep the newest 7 successful scheduled backups)', () => {
    const day = (n: number) => at(`2026-11-${String(n).padStart(2, '0')}T15:00:00Z`);
    const scheduled = (n: number, over: Partial<Backup> = {}): Row => ({
      id: `s${n}`, scheduled: true, status: BackupStatus.SUCCESS, storageKey: `backups/s${n}.zip`,
      createdAt: day(n), prunedAt: null, ...over,
    });

    it('keeps 7, prunes the older ones: deletes the object, clears the key, stamps prunedAt, keeps the row', async () => {
      const s = setup(Array.from({ length: 10 }, (_v, i) => scheduled(i + 1)));
      const res = await s.service.pruneScheduledBackups(at('2026-11-20T00:00:00Z'));
      expect(SCHEDULED_BACKUPS_KEPT).toBe(7);
      expect(res).toEqual({ pruned: 3, failed: 0 });
      expect(s.storage.deleteObject.mock.calls.map((c) => c[0]).sort()).toEqual([
        'backups/s1.zip', 'backups/s2.zip', 'backups/s3.zip',
      ]);
      for (const id of ['s1', 's2', 's3']) {
        expect(s.rows.find((r) => r.id === id)).toMatchObject({ storageKey: null, prunedAt: at('2026-11-20T00:00:00Z') });
      }
      for (const id of ['s4', 's5', 's6', 's7', 's8', 's9', 's10']) {
        expect(s.rows.find((r) => r.id === id)).toMatchObject({ storageKey: `backups/${id}.zip`, prunedAt: null });
      }
      expect(s.rows).toHaveLength(10);
    });

    it('is idempotent: a second run prunes nothing', async () => {
      const s = setup(Array.from({ length: 9 }, (_v, i) => scheduled(i + 1)));
      await s.service.pruneScheduledBackups();
      s.storage.deleteObject.mockClear();
      await expect(s.service.pruneScheduledBackups()).resolves.toEqual({ pruned: 0, failed: 0 });
      expect(s.storage.deleteObject).not.toHaveBeenCalled();
    });

    it('exactly 7 or fewer: nothing is pruned', async () => {
      const s = setup(Array.from({ length: 7 }, (_v, i) => scheduled(i + 1)));
      await expect(s.service.pruneScheduledBackups()).resolves.toEqual({ pruned: 0, failed: 0 });
    });

    it('never prunes manual backups, however many or old', async () => {
      const manual = Array.from({ length: 12 }, (_v, i) => ({
        id: `m${i}`, scheduled: false, status: BackupStatus.SUCCESS, storageKey: `backups/m${i}.zip`,
        createdAt: at(`2025-01-${String(i + 1).padStart(2, '0')}T00:00:00Z`), prunedAt: null,
      }));
      const s = setup([...manual, ...Array.from({ length: 8 }, (_v, i) => scheduled(i + 1))]);
      await s.service.pruneScheduledBackups();
      const deleted = s.storage.deleteObject.mock.calls.map((c) => c[0] as string);
      expect(deleted).toEqual(['backups/s1.zip']);
      expect(deleted.some((k) => k.includes('/m'))).toBe(false);
      expect(s.rows.filter((r) => !r.scheduled).every((r) => r.storageKey && !r.prunedAt)).toBe(true);
      // the query itself only asks for scheduled successful rows
      expect(s.repo.find).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ scheduled: true, status: BackupStatus.SUCCESS }) }),
      );
    });

    it('failed and running scheduled backups do not count towards the 7', async () => {
      const s = setup([
        ...Array.from({ length: 7 }, (_v, i) => scheduled(i + 1)),
        scheduled(8, { status: BackupStatus.FAILED, storageKey: null }),
        scheduled(9, { status: BackupStatus.RUNNING, storageKey: null }),
      ]);
      await expect(s.service.pruneScheduledBackups()).resolves.toEqual({ pruned: 0, failed: 0 });
    });

    it('a storage failure keeps that row unpruned (retry next time) and does not stop the others', async () => {
      const s = setup(Array.from({ length: 10 }, (_v, i) => scheduled(i + 1)));
      s.storage.deleteObject.mockImplementation(async (k: string) => {
        if (k === 'backups/s2.zip') throw new Error('s3 down');
      });
      const res = await s.service.pruneScheduledBackups();
      expect(res).toEqual({ pruned: 2, failed: 1 });
      expect(s.rows.find((r) => r.id === 's2')).toMatchObject({ storageKey: 'backups/s2.zip', prunedAt: null });
      expect(s.audit.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'admin.backup.prune_failed', resourceId: 's2' }));
      s.storage.deleteObject.mockReset();
      await expect(s.service.pruneScheduledBackups()).resolves.toEqual({ pruned: 1, failed: 0 });
    });

    it('runs after a scheduled backup succeeds, never after a manual one, and a prune failure cannot fail markSuccess', async () => {
      const s = setup([
        ...Array.from({ length: 8 }, (_v, i) => scheduled(i + 1)),
        { id: 'new', scheduled: true, status: BackupStatus.RUNNING, createdBy: SYSTEM_BACKUP_ACTOR_ID, createdAt: day(9) },
      ]);
      await s.service.markSuccess('new', { storageKey: 'backups/new.zip', fileName: 'n.zip', fileSize: '1', checksum: 'c' } as never);
      expect(s.rows.find((r) => r.id === 'new')).toMatchObject({ status: BackupStatus.SUCCESS });
      expect(s.rows.filter((r) => r.prunedAt).map((r) => r.id).sort()).toEqual(['s1', 's2']);
      const completed = s.audit.info.mock.calls.map((c) => c[0]).find((a) => a.action === 'admin.backup.completed');
      expect(completed.actorId).toBeUndefined();

      const m = setup([
        ...Array.from({ length: 8 }, (_v, i) => scheduled(i + 1)),
        { id: 'man', scheduled: false, status: BackupStatus.RUNNING, createdBy: 'admin-1', createdAt: day(9) },
      ]);
      await m.service.markSuccess('man', { storageKey: 'backups/man.zip', fileName: 'm.zip', fileSize: '1', checksum: 'c' } as never);
      expect(m.storage.deleteObject).not.toHaveBeenCalled();
      expect(m.audit.info.mock.calls.map((c) => c[0]).find((a) => a.action === 'admin.backup.completed').actorId).toBe('admin-1');

      const f = setup([{ id: 'new', scheduled: true, status: BackupStatus.RUNNING, createdBy: SYSTEM_BACKUP_ACTOR_ID, createdAt: day(9) }]);
      f.repo.find.mockRejectedValueOnce(new Error('db hiccup'));
      await expect(
        f.service.markSuccess('new', { storageKey: 'k', fileName: 'n.zip', fileSize: '1', checksum: 'c' } as never),
      ).resolves.toBe(true);
      expect(f.audit.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'admin.backup.prune_failed' }));
    });
  });
});
