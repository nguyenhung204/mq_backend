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
  const audit = { info: jest.fn(), error: jest.fn() };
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
  });
  afterAll(async () => {
    if (saved === undefined) delete process.env.BACKUP_DAILY_ENABLED;
    else process.env.BACKUP_DAILY_ENABLED = saved;
    await dropScratchDb(ds, 't_backups');
  });
  beforeEach(async () => {
    process.env.BACKUP_DAILY_ENABLED = 'true';
    for (const m of [audit.info, audit.error, queue.add, storage.deleteObject]) m.mockReset();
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
});
