import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { BackupScheduled1724730000000 } from '../../database/migrations/1724730000000-BackupScheduled';
import { Backup, BackupStatus, BackupType } from './entities/backup.entity';
import { BackupsService, SYSTEM_BACKUP_ACTOR_ID } from './backups.service';

/** R6 on real Postgres: advisory lock + per-day dedupe, the prune query, manual rows untouched. Gated on TEST_DB_URL. */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('scheduled backups on real Postgres (R6)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  const audit = { info: jest.fn(), error: jest.fn(), warn: jest.fn() };
  const queue = { add: jest.fn() };
  const storage = { deleteObject: jest.fn() };
  let service: BackupsService;
  const saved = process.env.BACKUP_DAILY_ENABLED;

  beforeAll(async () => {
    ds = await openScratchDb('t_backups', { entities: [Backup], synchronize: true });
    // the migration must be idempotent on a table that already has the columns
    const qr = ds.createQueryRunner();
    await new BackupScheduled1724730000000().up(qr);
    await qr.release();
    service = new BackupsService(ds.getRepository(Backup), queue as never, storage as never, audit as never);
    // own advisory key: another jest process on the same database must not make this spec skip (F14)
    service.scheduledLockKey = 7_000_000 + Math.floor(Math.random() * 1_000_000);
  });
  afterAll(async () => {
    if (saved === undefined) delete process.env.BACKUP_DAILY_ENABLED;
    else process.env.BACKUP_DAILY_ENABLED = saved;
    await dropScratchDb(ds, 't_backups');
  });
  beforeEach(async () => {
    process.env.BACKUP_DAILY_ENABLED = 'true';
    for (const m of [audit.info, audit.error, audit.warn, queue.add, storage.deleteObject]) m.mockReset();
    queue.add.mockResolvedValue(undefined);
    storage.deleteObject.mockResolvedValue(undefined);
    await ds.query('DELETE FROM backups');
  });

  const insert = (over: Partial<Backup>) =>
    ds.getRepository(Backup).insert({
      backupType: BackupType.FULL, status: BackupStatus.SUCCESS, progress: 100,
      createdBy: SYSTEM_BACKUP_ACTOR_ID, scheduled: true, ...over,
    } as never);

  it('queues one scheduled row (system actor, scheduled = true) and refuses a second on the same Taipei day', async () => {
    const now = new Date();
    const first = await service.createScheduled(now);
    expect(first.status).toBe('QUEUED');
    // finish it so the "active" guard is not what stops the second call
    await ds.query(`UPDATE backups SET status = 'SUCCESS'`);
    await expect(service.createScheduled(now)).resolves.toEqual({ status: 'SKIPPED_ALREADY_TODAY' });
    const rows = await ds.query('SELECT created_by, scheduled FROM backups');
    expect(rows).toEqual([{ created_by: SYSTEM_BACKUP_ACTOR_ID, scheduled: true }]);
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it('two simultaneous scheduler ticks (two app instances) create exactly one backup', async () => {
    const now = new Date();
    const results = await Promise.all([service.createScheduled(now), service.createScheduled(now), service.createScheduled(now)]);
    expect(results.filter((r) => r.status === 'QUEUED')).toHaveLength(1);
    expect(await ds.query('SELECT 1 FROM backups')).toHaveLength(1);
  });

  it('prune keeps the newest 7 scheduled successes, leaves manual rows alone, and stores prunedAt', async () => {
    for (let i = 1; i <= 9; i += 1) {
      await insert({ storageKey: `s${i}.zip`, createdAt: new Date(`2026-11-0${i}T15:00:00Z`) });
    }
    await insert({ storageKey: 'm-old.zip', scheduled: false, createdBy: '00000000-0000-4000-8000-000000000001', createdAt: new Date('2020-01-01T00:00:00Z') });
    await insert({ storageKey: null, status: BackupStatus.FAILED, createdAt: new Date('2026-10-01T00:00:00Z') });

    await expect(service.pruneScheduledBackups(new Date('2026-11-20T00:00:00Z'))).resolves.toEqual({ pruned: 2, failed: 0 });
    expect(storage.deleteObject.mock.calls.map((c) => c[0]).sort()).toEqual(['s1.zip', 's2.zip']);
    const rows = await ds.query('SELECT storage_key, scheduled, pruned_at FROM backups ORDER BY created_at');
    expect(rows.filter((r: { pruned_at: Date | null }) => r.pruned_at).length).toBe(2);
    expect(rows.find((r: { storage_key: string | null }) => r.storage_key === 'm-old.zip').pruned_at).toBeNull();
    await expect(service.pruneScheduledBackups()).resolves.toEqual({ pruned: 0, failed: 0 });
  });

  describe('conditional writes and the stuck-row reaper (real SQL)', () => {
    const NOW = new Date('2026-11-15T15:00:00Z');
    const H = 3_600_000;
    const row = async (over: Partial<Backup>) => {
      const r = await ds.getRepository(Backup).save(
        ds.getRepository(Backup).create({
          backupType: BackupType.FULL, status: BackupStatus.RUNNING, progress: 10,
          createdBy: '00000000-0000-4000-8000-000000000001', scheduled: false, ...over,
        } as never) as never,
      );
      return (r as unknown as Backup).id;
    };
    const get = async (id: string) => (await ds.query('SELECT status, error, storage_key, finished_at FROM backups WHERE id = $1', [id]))[0];

    it('reaps a RUNNING row stuck > 6 h by started_at (or QUEUED by created_at) and queues the new backup; younger rows still block', async () => {
      const dead = await row({ startedAt: new Date(NOW.getTime() - 6 * H - 1000), createdAt: new Date(NOW.getTime() - 9 * H) });
      await expect(service.createScheduled(NOW)).resolves.toMatchObject({ status: 'QUEUED' });
      expect(await get(dead)).toMatchObject({ status: 'FAILED', storage_key: null });
      expect((await get(dead)).error).toMatch(/stuck in RUNNING/);
      await ds.query('DELETE FROM backups');
      await row({ startedAt: new Date(NOW.getTime() - 6 * H + 1000) });
      await expect(service.createScheduled(NOW)).resolves.toEqual({ status: 'SKIPPED_ACTIVE' });
    });

    it('the reaper (the real service method) is atomic: a row that finished or restarted after its read is left alone', async () => {
      const done = await row({ status: BackupStatus.SUCCESS, startedAt: new Date(NOW.getTime() - 9 * H), storageKey: 'k.zip' });
      const restarted = await row({ startedAt: NOW, createdAt: new Date(NOW.getTime() - 9 * H) }); // restarted just now
      const repo = ds.getRepository(Backup);
      const stale = async (id: string) => ({ ...(await repo.findOneByOrFail({ id })), status: BackupStatus.RUNNING, startedAt: new Date(NOW.getTime() - 9 * H) }) as Backup;
      const activeBackup = (service as unknown as { activeBackup: (r: typeof repo, n: Date) => Promise<Backup | null> }).activeBackup.bind(service);

      // the reaper READ a stale picture of the finished row; its conditional UPDATE must not touch it
      const spy = jest.spyOn(repo, 'findOne').mockResolvedValueOnce(await stale(done));
      const found = await activeBackup(repo, NOW); // then re-reads for real: the restarted row is active and fresh
      expect(found?.id).toBe(restarted);
      expect((await get(done)).status).toBe('SUCCESS');
      expect((await get(done)).storage_key).toBe('k.zip');
      expect((await get(restarted)).status).toBe('RUNNING');

      // same for a row that restarted (fresh started_at) after the stale read
      spy.mockResolvedValueOnce(await stale(restarted));
      await activeBackup(repo, NOW);
      expect((await get(restarted)).status).toBe('RUNNING');
      expect(audit.warn).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'admin.backup.stale_marked_failed' }));
      spy.mockRestore();
    });

    it('a reaped row is never revived or overwritten by its late worker (markRunning/markSuccess/markFailed/updateProgress)', async () => {
      const dead = await row({ startedAt: new Date(NOW.getTime() - 7 * H), createdAt: new Date(NOW.getTime() - 8 * H) });
      await service.createScheduled(NOW);
      await expect(service.markRunning(dead, '16')).rejects.toThrow(/no longer active/);
      await expect(service.markSuccess(dead, { storageKey: 'late.zip', fileName: 'f', fileSize: '1', checksum: 'c' } as never)).resolves.toBe(false);
      await service.markFailed(dead, new Error('late'));
      await service.updateProgress(dead, 90, BackupStatus.RUNNING);
      expect(await get(dead)).toMatchObject({ status: 'FAILED', storage_key: null });
      expect(await ds.query(`SELECT 1 FROM backups WHERE status IN ('QUEUED','RUNNING')`)).toHaveLength(1);
    });

    it('active rows move normally: QUEUED -> RUNNING -> SUCCESS, and a finished row ignores markFailed', async () => {
      const id = await row({ status: BackupStatus.QUEUED, progress: 0 });
      await service.markRunning(id, '16.2');
      await service.updateProgress(id, 50);
      await expect(service.markSuccess(id, { storageKey: 'ok.zip', fileName: 'f', fileSize: '5', checksum: 'c' } as never)).resolves.toBe(true);
      await service.markFailed(id, new Error('too late'));
      expect(await get(id)).toMatchObject({ status: 'SUCCESS', storage_key: 'ok.zip', error: null });
    });
  });
});
