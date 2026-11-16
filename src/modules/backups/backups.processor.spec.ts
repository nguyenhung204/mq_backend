import { RedisKeys } from '../../common/constants/redis-keys';
import { until } from '../../common/testing/until';
import {
  BackupsProcessor,
  MAINTENANCE_SET_SCRIPT,
  MAINTENANCE_FLAG_TTL_SECONDS,
  MAINTENANCE_HEARTBEAT_MS,
} from './backups.processor';

jest.mock('archiver', () => ({ ZipArchive: jest.fn() }));
jest.mock('@nestjs/bullmq', () => ({
  Processor: () => () => undefined,
  InjectQueue: () => () => undefined,
  WorkerHost: class {},
}));

let dumpCb: ((err: Error | null, out?: unknown) => void) | undefined;
const spawned: Array<{ cmd: string; args: string[]; opts?: { env?: Record<string, string> } }> = [];
let autoDump = false;
let lastChild = { kill: jest.fn() };
jest.mock('child_process', () => ({
  execFile: (cmd: string, args: string[], ...rest: unknown[]) => {
    const cb = rest[rest.length - 1] as (e: Error | null, o?: unknown) => void;
    const opts = rest.length > 1 ? (rest[0] as { env?: Record<string, string> }) : undefined;
    spawned.push({ cmd, args, opts });
    if (args.includes('--version')) {
      cb(null, { stdout: 'pg_dump 16' });
    } else if (autoDump) {
      cb(null, { stdout: '' });
    } else {
      dumpCb = cb;
    }
    return lastChild;
  },
}));
jest.mock('fs/promises', () => ({
  mkdtemp: jest.fn(async (prefix: string) => `${prefix}abc123`),
  rm: jest.fn().mockResolvedValue(undefined),
  stat: jest.fn().mockResolvedValue({ size: 100 }),
}));
jest.mock('fs', () => ({
  ...jest.requireActual('fs'),
  createReadStream: jest.fn(),
  createWriteStream: jest.fn(),
}));

/**
 * Shared module mocks (fs, fs/promises, child_process) live at file level, so
 * every test starts from the same known state whatever order --randomize
 * picks. Without this a previous test's stat mock (e.g. a non-private temp
 * dir) leaked into the next describe and made process() reject after its test
 * had finished, crashing the jest worker.
 */
beforeEach(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fsp = require('fs/promises') as { rm: jest.Mock; stat: jest.Mock; mkdtemp: jest.Mock };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as { createReadStream: jest.Mock; createWriteStream: jest.Mock };
  fsp.stat.mockReset().mockResolvedValue({ size: 100 });
  fsp.rm.mockReset().mockResolvedValue(undefined);
  fsp.mkdtemp.mockReset().mockImplementation(async (prefix: string) => `${prefix}abc123`);
  fs.createReadStream.mockReset();
  fs.createWriteStream.mockReset();
  dumpCb = undefined;
  autoDump = false;
  spawned.length = 0;
  lastChild = { kill: jest.fn() };
  delete process.env.BACKUP_MAX_BYTES;
});

/**
 * The processor talks to Redis through two owner-aware scripts. These suites assert the
 * intent (flag set with a TTL, refreshed, deleted) through the old spies; the scripts'
 * owner logic itself is tested in the 'owner-aware maintenance flag' suite below.
 */
function adaptRedis(r: { raw: { set: jest.Mock; eval: jest.Mock }; del: jest.Mock }): void {
  r.raw.eval.mockReset().mockImplementation(async (script: string, _n: number, key: string, id: string, ttl?: string) => {
    if (script === MAINTENANCE_SET_SCRIPT) {
      await r.raw.set(key, id, 'EX', Number(ttl));
      return 1;
    }
    await r.del(key);
    return 1;
  });
}

describe('BackupsProcessor maintenance flag (S2)', () => {
  const redis = { raw: { set: jest.fn(), eval: jest.fn() }, del: jest.fn() };
  const backups = {
    markRunning: jest.fn(),
    markFailed: jest.fn(),
    updateProgress: jest.fn(),
  };
  const config = { getOrThrow: () => 'postgres://x' };
  const storage = { uploadObjectStream: jest.fn(), uploadObject: jest.fn(), deleteObject: jest.fn() };
  let processor: BackupsProcessor;

  beforeEach(() => {
    jest.useFakeTimers();
    redis.raw.set.mockReset().mockResolvedValue('OK');
    redis.del.mockReset().mockResolvedValue(1);
    adaptRedis(redis);
    backups.markRunning.mockReset().mockResolvedValue(undefined);
    backups.markFailed.mockReset().mockResolvedValue(undefined);
    dumpCb = undefined;
    spawned.length = 0;
    autoDump = false;
    lastChild = { kill: jest.fn() };
    processor = new BackupsProcessor(backups as never, redis as never, storage as never, config as never);
  });
  afterEach(() => jest.useRealTimers());

  it('sets the flag with a TTL, refreshes it while running, clears it in finally', async () => {
    const run = processor.process({ data: { backupId: 'b1' } } as never);
    await until(() => dumpCb !== undefined, 'pg_dump started (b1)');
    expect(redis.raw.set).toHaveBeenCalledWith(
      RedisKeys.maintenanceWrites,
      'b1',
      'EX',
      MAINTENANCE_FLAG_TTL_SECONDS,
    );
    expect(MAINTENANCE_HEARTBEAT_MS).toBeLessThan(MAINTENANCE_FLAG_TTL_SECONDS * 1000);

    await jest.advanceTimersByTimeAsync(MAINTENANCE_HEARTBEAT_MS * 2);
    expect(redis.raw.set).toHaveBeenCalledTimes(3);
    expect(redis.del).not.toHaveBeenCalled();

    dumpCb!(new Error('pg_dump crashed'));
    await expect(run).rejects.toThrow('pg_dump crashed');
    expect(redis.del).toHaveBeenCalledWith(RedisKeys.maintenanceWrites);

    // heartbeat stopped after the run
    await jest.advanceTimersByTimeAsync(MAINTENANCE_HEARTBEAT_MS * 3);
    expect(redis.raw.set).toHaveBeenCalledTimes(3);
  });

  it('a heartbeat failure does not abort the backup', async () => {
    const run = processor.process({ data: { backupId: 'b2' } } as never);
    await until(() => dumpCb !== undefined, 'pg_dump started (b2)');
    redis.raw.set.mockRejectedValue(new Error('redis blip'));
    await jest.advanceTimersByTimeAsync(MAINTENANCE_HEARTBEAT_MS);
    dumpCb!(new Error('stop'));
    await expect(run).rejects.toThrow('stop');
    expect(redis.del).toHaveBeenCalled();
  });

  it('an in-flight heartbeat lands before the delete (flag cannot be re-armed after the run)', async () => {
    const run = processor.process({ data: { backupId: 'b3' } } as never);
    await until(() => dumpCb !== undefined, 'pg_dump started (b3)');
    const order: string[] = [];
    let finishBeat!: () => void;
    redis.raw.set.mockImplementationOnce(
      () =>
        new Promise((res) => {
          finishBeat = () => {
            order.push('set');
            res('OK');
          };
        }),
    );
    redis.del.mockImplementation(async () => {
      order.push('del');
      return 1;
    });
    await jest.advanceTimersByTimeAsync(MAINTENANCE_HEARTBEAT_MS); // heartbeat now pending
    dumpCb!(new Error('boom'));
    await until(() => backups.markFailed.mock.calls.length > 0, 'failure recorded (b3)');
    for (let i = 0; i < 50; i += 1) await Promise.resolve(); // let finally reach `await lastBeat`
    expect(order).toEqual([]); // delete is waiting for the pending set
    finishBeat();
    await expect(run).rejects.toThrow('boom');
    expect(order).toEqual(['set', 'del']);
  });
});

describe('BackupsProcessor dump and upload (X-06)', () => {
  const redis = { raw: { set: jest.fn(), eval: jest.fn() }, del: jest.fn() };
  const backups = {
    markRunning: jest.fn(),
    markFailed: jest.fn(),
    markSuccess: jest.fn(),
    updateProgress: jest.fn(),
  };
  const storage = { uploadObjectStream: jest.fn(), uploadObject: jest.fn(), deleteObject: jest.fn() };
  const URL_WITH_PW = 'postgres://dbuser:s3cr%40t-pw@db.internal:6543/mqdb?sslmode=require';
  const config = { getOrThrow: () => URL_WITH_PW };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fsp = require('fs/promises') as { rm: jest.Mock; stat: jest.Mock; mkdtemp: jest.Mock };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as { createReadStream: jest.Mock };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Readable } = require('stream') as typeof import('stream');
  let processor: BackupsProcessor;

  beforeEach(() => {
    autoDump = true;
    lastChild = { kill: jest.fn() };
    dumpCb = undefined;
    spawned.length = 0;
    redis.raw.set.mockReset().mockResolvedValue('OK');
    redis.del.mockReset().mockResolvedValue(1);
    adaptRedis(redis);
    for (const f of Object.values(backups)) f.mockReset().mockResolvedValue(undefined);
    backups.markSuccess.mockResolvedValue(true);
    storage.uploadObjectStream.mockReset().mockResolvedValue(undefined);
    storage.deleteObject.mockReset().mockResolvedValue(undefined);
    storage.uploadObject.mockReset();
    fsp.rm.mockReset().mockResolvedValue(undefined);
    fsp.stat.mockReset().mockResolvedValue({ size: 1234 });
    fs.createReadStream.mockReset().mockImplementation(() => Readable.from([Buffer.from('zipbytes')]));
    delete process.env.BACKUP_MAX_BYTES;
    processor = new BackupsProcessor(backups as never, redis as never, storage as never, config as never);
    jest.spyOn(processor as never, 'createArchive').mockResolvedValue(undefined as never);
  });
  afterEach(() => {
    delete process.env.BACKUP_MAX_BYTES;
  });

  it('never puts the DB URL or password in argv; credentials go through PG* env only', async () => {
    await processor.process({ data: { backupId: 'b1' } } as never);
    const dump = spawned.find((c) => !c.args.includes('--version'))!;
    for (const call of spawned) {
      const argv = [call.cmd, ...call.args].join(' ');
      expect(argv).not.toContain('s3cr');
      expect(argv).not.toContain('dbuser');
      expect(argv).not.toContain('postgres://');
      expect(argv).not.toContain('--dbname');
    }
    expect(dump.args).toEqual(['--format=custom', expect.stringMatching(/^--file=.*database\.dump$/)]);
    expect(dump.opts!.env).toMatchObject({
      PGHOST: 'db.internal',
      PGPORT: '6543',
      PGUSER: 'dbuser',
      PGPASSWORD: 's3cr@t-pw',
      PGDATABASE: 'mqdb',
      PGSSLMODE: 'require',
    });
  });

  it('streams the archive: file stream + content length, never a Buffer, checksum from the stream', async () => {
    await processor.process({ data: { backupId: 'b2' } } as never);
    expect(storage.uploadObject).not.toHaveBeenCalled();
    expect(storage.uploadObjectStream).toHaveBeenCalledTimes(1);
    const [key, body, type, length] = storage.uploadObjectStream.mock.calls[0];
    expect(key).toMatch(/^backups\/\d{4}\/\d{2}\/b2\.zip$/);
    expect(Buffer.isBuffer(body)).toBe(false);
    expect(typeof (body as { pipe?: unknown }).pipe).toBe('function');
    expect(type).toBe('application/zip');
    expect(length).toBe(1234);
    expect(backups.markSuccess).toHaveBeenCalledWith(
      'b2',
      expect.objectContaining({
        fileSize: '1234',
        // sha256('zipbytes')
        checksum: expect.stringMatching(/^[0-9a-f]{64}$/),
      }),
    );
  });

  it('removes the temp dir and the flag on success', async () => {
    await processor.process({ data: { backupId: 'b3' } } as never);
    expect(fsp.rm).toHaveBeenCalledWith(expect.stringContaining('b3'), { recursive: true, force: true });
    expect(redis.del).toHaveBeenCalled();
  });

  it('removes the temp dir and the flag when the upload fails, and marks the backup failed', async () => {
    storage.uploadObjectStream.mockRejectedValue(new Error('s3 down'));
    await expect(processor.process({ data: { backupId: 'b4' } } as never)).rejects.toThrow('s3 down');
    expect(fsp.rm).toHaveBeenCalledWith(expect.stringContaining('b4'), { recursive: true, force: true });
    expect(redis.del).toHaveBeenCalled();
    expect(backups.markFailed).toHaveBeenCalled();
    expect(backups.markSuccess).not.toHaveBeenCalled();
  });

  it('refuses an oversized dump or archive: nothing uploaded, temp dir removed', async () => {
    process.env.BACKUP_MAX_BYTES = '1000';
    await expect(processor.process({ data: { backupId: 'b5' } } as never)).rejects.toThrow(/above the 1000 byte cap/);
    expect(storage.uploadObjectStream).not.toHaveBeenCalled();
    expect(fsp.rm).toHaveBeenCalled();

    fsp.stat.mockReset().mockResolvedValueOnce({ size: 1 }).mockResolvedValueOnce({ size: 10 }).mockResolvedValue({ size: 5000 });
    fsp.rm.mockClear();
    await expect(processor.process({ data: { backupId: 'b6' } } as never)).rejects.toThrow(/archive is 5000/);
    expect(storage.uploadObjectStream).not.toHaveBeenCalled();
    expect(fsp.rm).toHaveBeenCalled();
  });

  it('pg_dump failure never leaks the password through the thrown error or markFailed', async () => {
    autoDump = false;
    const run = processor.process({ data: { backupId: 'b7' } } as never);
    await until(() => dumpCb !== undefined, 'pg_dump started (b7)');
    dumpCb!(new Error('pg_dump: connection to server failed'));
    await expect(run).rejects.toThrow();
    expect(JSON.stringify(backups.markFailed.mock.calls)).not.toContain('s3cr');
  });
});

import { buildPgEnv } from './pg-env';
import {
  assertPrivateDir,
  BackupTooLargeError,
  DEFAULT_BACKUP_MAX_BYTES,
  DUMP_SIZE_POLL_MS,
  parseBackupMaxBytes,
} from './backups.processor';

describe('backup hardening (round 4)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fsp = require('fs/promises') as { rm: jest.Mock; stat: jest.Mock; mkdtemp: jest.Mock };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as { createReadStream: jest.Mock };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Readable } = require('stream') as typeof import('stream');
  const redis = { raw: { set: jest.fn(), eval: jest.fn() }, del: jest.fn() };
  const backups = { markRunning: jest.fn(), markFailed: jest.fn(), markSuccess: jest.fn(), updateProgress: jest.fn(), get: jest.fn() };
  const storage = { uploadObjectStream: jest.fn(), deleteObject: jest.fn() };
  const URL_PW = 'postgres://dbuser:s3cr%40t@db.internal:5432/mqdb';
  let processor: BackupsProcessor;

  beforeEach(() => {
    autoDump = true;
    dumpCb = undefined;
    lastChild = { kill: jest.fn() };
    spawned.length = 0;
    redis.raw.set.mockReset().mockResolvedValue('OK');
    redis.del.mockReset().mockResolvedValue(1);
    adaptRedis(redis);
    for (const f of Object.values(backups)) f.mockReset().mockResolvedValue(undefined);
    backups.markSuccess.mockResolvedValue(true);
    storage.uploadObjectStream.mockReset().mockResolvedValue(undefined);
    storage.deleteObject.mockReset().mockResolvedValue(undefined);
    fsp.rm.mockReset().mockResolvedValue(undefined);
    fsp.mkdtemp.mockClear();
    fsp.stat.mockReset().mockResolvedValue({ size: 100 });
    fs.createReadStream
      .mockReset()
      .mockImplementation((p: string) =>
        Readable.from([Buffer.from(String(p).endsWith('backup.zip') ? 'zipbytes' : 'dumpbytes')]),
      );
    delete process.env.BACKUP_MAX_BYTES;
    processor = new BackupsProcessor(backups as never, redis as never, storage as never, { getOrThrow: () => URL_PW } as never);
    jest.spyOn(processor as never, 'createArchive').mockResolvedValue(undefined as never);
  });
  afterEach(() => {
    delete process.env.BACKUP_MAX_BYTES;
    jest.useRealTimers();
  });

  it('B5: a worker whose row was reaped (markRunning throws BackupNotActiveError) stops: no dump, no markFailed, no throw', async () => {
    const { BackupNotActiveError } = jest.requireActual('./backups.service') as typeof import('./backups.service');
    backups.markRunning.mockRejectedValue(new BackupNotActiveError('b20'));
    await expect(processor.process({ data: { backupId: 'b20' } } as never)).resolves.toBeUndefined();
    expect(spawned.filter((c) => !c.args.includes('--version'))).toHaveLength(0); // no pg_dump
    expect(backups.markFailed).not.toHaveBeenCalled();
    expect(backups.markSuccess).not.toHaveBeenCalled();
    expect(storage.uploadObjectStream).not.toHaveBeenCalled();
  });

  it('B4: a worker that finishes after its row was closed (FAILED/reaped) deletes its own uploaded object and overwrites nothing', async () => {
    backups.markSuccess.mockResolvedValue(false);
    backups.get.mockResolvedValue({ id: 'b21', status: 'FAILED', storageKey: null });
    await processor.process({ data: { backupId: 'b21' } } as never);
    const key = (backups.markSuccess.mock.calls[0][1] as { storageKey: string }).storageKey;
    expect(storage.deleteObject).toHaveBeenCalledWith(key);
    expect(backups.markFailed).not.toHaveBeenCalled();
  });

  it('F18: duplicate-run overlap: the row is already SUCCESS with the SAME key -> the object is kept', async () => {
    backups.markSuccess.mockResolvedValue(false);
    backups.get.mockImplementation(async () => ({
      id: 'b23',
      status: 'SUCCESS',
      storageKey: (backups.markSuccess.mock.calls[0][1] as { storageKey: string }).storageKey,
    }));
    await processor.process({ data: { backupId: 'b23' } } as never);
    expect(storage.deleteObject).not.toHaveBeenCalled();
  });

  it.each([
    ['SUCCESS with another key', { status: 'SUCCESS', storageKey: 'backups/2020/01/other.zip' }],
    ['SUCCESS without a key', { status: 'SUCCESS', storageKey: null }],
    ['FAILED with the same key', { status: 'FAILED', storageKey: 'SAME' }],
  ])('F18: row %s -> the uploaded object is deleted', async (_label, row) => {
    backups.markSuccess.mockResolvedValue(false);
    backups.get.mockImplementation(async () => ({
      id: 'b24',
      ...row,
      storageKey: row.storageKey === 'SAME' ? (backups.markSuccess.mock.calls[0][1] as { storageKey: string }).storageKey : row.storageKey,
    }));
    await processor.process({ data: { backupId: 'b24' } } as never);
    expect(storage.deleteObject).toHaveBeenCalledTimes(1);
  });

  it('F18: the row cannot be re-read (deleted) -> the uploaded object is deleted', async () => {
    backups.markSuccess.mockResolvedValue(false);
    backups.get.mockRejectedValue(new Error('not found'));
    await processor.process({ data: { backupId: 'b25' } } as never);
    expect(storage.deleteObject).toHaveBeenCalledTimes(1);
  });

  it('a recorded success keeps the uploaded object', async () => {
    await processor.process({ data: { backupId: 'b22' } } as never);
    expect(storage.deleteObject).not.toHaveBeenCalled();
  });

  it('N03/N04: the temp dir comes from mkdtemp under the OS temp dir (no shared fixed parent)', async () => {
    await processor.process({ data: { backupId: 'b9' } } as never);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const prefix = fsp.mkdtemp.mock.calls[0][0] as string;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    expect(prefix.startsWith((require('os') as typeof import('os')).tmpdir())).toBe(true);
    expect(prefix).toContain('mq-backup-b9-');
    expect(prefix).not.toContain('/tmp/mq-backup/');
  });

  it('assertPrivateDir rejects group/other access and a foreign owner', () => {
    expect(() => assertPrivateDir({ mode: 0o40700, uid: process.getuid?.() })).not.toThrow();
    expect(() => assertPrivateDir({ mode: 0o40755 })).toThrow(/accessible to other users/);
    expect(() => assertPrivateDir({ mode: 0o40770 })).toThrow(/accessible/);
    expect(() => assertPrivateDir({ mode: 0o40700, uid: (process.getuid?.() ?? 0) + 1 })).toThrow(/not owned/);
  });

  it('refuses a temp dir that is not private and uploads nothing', async () => {
    fsp.stat.mockReset().mockResolvedValue({ size: 1, mode: 0o40777, uid: process.getuid?.() });
    await expect(processor.process({ data: { backupId: 'b10' } } as never)).rejects.toThrow(/other users/);
    expect(storage.uploadObjectStream).not.toHaveBeenCalled();
    expect(fsp.rm).toHaveBeenCalled();
  });

  it('N09/N11: cap boundary and BACKUP_MAX_BYTES parsing', async () => {
    expect(parseBackupMaxBytes(undefined)).toEqual({ bytes: DEFAULT_BACKUP_MAX_BYTES });
    expect(parseBackupMaxBytes('2048')).toEqual({ bytes: 2048 });
    for (const bad of ['-1', '0', 'abc', '1e3', '1.5', '99999999999999999999']) {
      const r = parseBackupMaxBytes(bad);
      expect(r.bytes).toBe(DEFAULT_BACKUP_MAX_BYTES);
      expect(r.warning).toContain('BACKUP_MAX_BYTES');
    }
    process.env.BACKUP_MAX_BYTES = '1000';
    fsp.stat.mockReset().mockResolvedValue({ size: 1000 }); // == cap: allowed
    await processor.process({ data: { backupId: 'b11' } } as never);
    expect(storage.uploadObjectStream).toHaveBeenCalled();
    fsp.stat.mockReset().mockResolvedValue({ size: 1001 }); // > cap: refused
    await expect(processor.process({ data: { backupId: 'b12' } } as never)).rejects.toBeInstanceOf(BackupTooLargeError);
  });

  it('N2-3: a dump that grows past the cap while pg_dump runs is killed', async () => {
    jest.useFakeTimers();
    process.env.BACKUP_MAX_BYTES = '1000';
    autoDump = false;
    fsp.stat.mockReset().mockImplementation(async (p: string) =>
      p.endsWith('database.dump') ? { size: 5000 } : { size: 1 },
    );
    const run = processor.process({ data: { backupId: 'b13' } } as never);
    const settled = run.catch((e: unknown) => e);
    await until(() => dumpCb !== undefined, 'pg_dump started (b13)');
    await jest.advanceTimersByTimeAsync(DUMP_SIZE_POLL_MS);
    await until(() => lastChild.kill.mock.calls.length > 0, 'child killed (b13)');
    expect(lastChild.kill).toHaveBeenCalledWith('SIGKILL');
    dumpCb!(new Error('killed'));
    const err = await settled;
    expect(err).toBeInstanceOf(BackupTooLargeError);
    expect(storage.uploadObjectStream).not.toHaveBeenCalled();
    expect(fsp.rm).toHaveBeenCalled();
  });

  it('N-2: the read stream is destroyed when the upload rejects', async () => {
    let body: import('stream').Readable | undefined;
    fs.createReadStream.mockImplementation(() => (body = Readable.from([Buffer.from('x')])));
    storage.uploadObjectStream.mockImplementation(async (_k: string, b: import('stream').Readable) => {
      body = b;
      throw new Error('s3 down');
    });
    await expect(processor.process({ data: { backupId: 'b14' } } as never)).rejects.toThrow('s3 down');
    expect(body!.destroyed).toBe(true);
  });

  it('N15: a read error while hashing fails the backup', async () => {
    fs.createReadStream.mockImplementationOnce(() => {
      const r = new Readable({ read() { this.destroy(new Error('EIO')); } });
      return r;
    });
    await expect(processor.process({ data: { backupId: 'b15' } } as never)).rejects.toThrow('EIO');
    expect(storage.uploadObjectStream).not.toHaveBeenCalled();
  });

  it('N14: the checksum is the sha256 of the streamed archive', async () => {
    await processor.process({ data: { backupId: 'b16' } } as never);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const expected = (require('crypto') as typeof import('crypto')).createHash('sha256').update('zipbytes').digest('hex');
    expect(backups.markSuccess).toHaveBeenCalledWith('b16', expect.objectContaining({ checksum: expected }));
  });

  it('N2-4: backup.error is a generic message per stage; the real cause only rides along as cause', async () => {
    autoDump = false;
    const run = processor.process({ data: { backupId: 'b17' } } as never);
    await until(() => dumpCb !== undefined, 'pg_dump started (b7)');
    const real = new Error('pg_dump: error: connection to server at "db.internal" (10.0.0.5), port 5432 failed for user "dbuser"');
    dumpCb!(real);
    await expect(run).rejects.toBe(real);
    const arg = backups.markFailed.mock.calls[0][1] as Error & { cause?: unknown };
    expect(arg.message).toBe('pg_dump failed (details are in the server log)');
    expect(arg.message).not.toContain('db.internal');
    expect(arg.message).not.toContain('dbuser');
    expect(arg.cause).toBe(real);

    backups.markFailed.mockClear();
    storage.uploadObjectStream.mockRejectedValue(new Error('AccessDenied key AKIA...'));
    autoDump = true;
    await expect(processor.process({ data: { backupId: 'b18' } } as never)).rejects.toThrow('AccessDenied');
    expect((backups.markFailed.mock.calls[0][1] as Error).message).toMatch(/^Uploading the backup to storage failed/);
  });

  it('N24/N25: the stream upload sends ContentLength and a private cache header', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { StorageService } = require('../../infra/storage/storage.service') as typeof import('../../infra/storage/storage.service');
    const sent: Array<{ input: Record<string, unknown> }> = [];
    const svc = Object.create(StorageService.prototype) as { uploadObjectStream: (...a: unknown[]) => Promise<void> };
    Object.assign(svc, { bucket: 'b', client: { send: async (c: { input: Record<string, unknown> }) => void sent.push(c) } });
    await svc.uploadObjectStream('k', Readable.from([]), 'application/zip', 77);
    expect(sent[0].input).toMatchObject({ ContentLength: 77, CacheControl: 'private, no-store', Key: 'k' });
  });
});

describe('buildPgEnv', () => {
  it('decodes credentials and omits what the URL lacks', () => {
    const env = buildPgEnv('postgres://u:p%2Fw@h/d');
    expect(env).toMatchObject({ PGHOST: 'h', PGUSER: 'u', PGPASSWORD: 'p/w', PGDATABASE: 'd' });
    expect(env.PGPORT).toBeUndefined();
    expect(env.PGSSLMODE).toBeUndefined();
  });
  it('passes only PATH and PG* variables (no inherited secrets)', () => {
    process.env.JWT_ACCESS_SECRET = 'should-not-leak';
    const env = buildPgEnv('postgres://u:p@h:5/d');
    delete process.env.JWT_ACCESS_SECRET;
    expect(Object.keys(env).every((k) => k === 'PATH' || k.startsWith('PG'))).toBe(true);
  });

  it('N20: user and password are percent-decoded; special characters survive', () => {
    const env = buildPgEnv('postgres://b%40k:p%40ss%2Fw%3Ard%25%23@h/d');
    expect(env.PGUSER).toBe('b@k');
    expect(env.PGPASSWORD).toBe('p@ss/w:rd%#');
  });

  it('F-R2-2: IPv6 hosts lose their brackets', () => {
    expect(buildPgEnv('postgres://u:p@[::1]:5433/d').PGHOST).toBe('::1');
  });

  it('F-R2-2: ?host= socket URLs and a missing database name', () => {
    const env = buildPgEnv('postgres://u:p@/mq?host=/var/run/postgresql&port=5433');
    expect(env).toMatchObject({ PGHOST: '/var/run/postgresql', PGPORT: '5433', PGDATABASE: 'mq' });
    expect(buildPgEnv('postgres://u:p@h').PGDATABASE).toBeUndefined();
  });

  it('F-R2-2: ssl=true and ssl* params are mapped, unsupported params are rejected by name', () => {
    expect(buildPgEnv('postgres://u:p@h/d?ssl=true').PGSSLMODE).toBe('require');
    expect(buildPgEnv('postgres://u:p@h/d?ssl=true&sslmode=verify-full').PGSSLMODE).toBe('verify-full');
    const env = buildPgEnv('postgres://u:p@h/d?sslmode=verify-full&sslrootcert=/etc/ca.pem&connect_timeout=5');
    expect(env).toMatchObject({ PGSSLMODE: 'verify-full', PGSSLROOTCERT: '/etc/ca.pem', PGCONNECT_TIMEOUT: '5' });
    expect(() => buildPgEnv('postgres://u:p@h/d?options=-csearch_path%3Dx')).toThrow(/"options" is not supported/);
    expect(() => buildPgEnv('postgres://u:p@h/d?ssl=maybe')).toThrow(/ssl/);
  });

  it('F-R2-2/N18: a malformed URL throws a generic error that never carries the input', () => {
    for (const bad of ['postgres://bk:S3cretPw@[::1:5432/db', 'not a url S3cretPw', 'mysql://bk:S3cretPw@h/d', 'postgres://bk:S3cr%ZZtPw@h/d']) {
      let err: Error | undefined;
      try {
        buildPgEnv(bad);
      } catch (e) {
        err = e as Error;
      }
      expect(err).toBeDefined();
      const dump = JSON.stringify(err, Object.getOwnPropertyNames(err)) + err!.message + String(err!.stack);
      expect(dump).not.toContain('S3cret');
      expect(dump).not.toContain('bk:');
      expect((err as Error & { input?: unknown }).input).toBeUndefined();
    }
  });
});


describe('owner-aware maintenance flag (F19)', () => {
  // in-memory Redis interpreting the two scripts' documented semantics
  const store = new Map<string, string>();
  const redis = {
    raw: {
      eval: jest.fn(async (script: string, _n: number, key: string, id: string) => {
        const cur = store.get(key);
        if (script === MAINTENANCE_SET_SCRIPT) {
          if (cur === undefined || cur === id) {
            store.set(key, id);
            return 1;
          }
          return 0;
        }
        if (cur === id) {
          store.delete(key);
          return 1;
        }
        return 0;
      }),
    },
  };
  const backups = { markRunning: jest.fn(), markFailed: jest.fn(), markSuccess: jest.fn(), updateProgress: jest.fn() };
  const storage = { uploadObjectStream: jest.fn(), deleteObject: jest.fn() };
  let processor: BackupsProcessor;

  beforeEach(() => {
    jest.useFakeTimers();
    store.clear();
    redis.raw.eval.mockClear();
    for (const f of Object.values(backups)) f.mockReset().mockResolvedValue(undefined);
    dumpCb = undefined;
    spawned.length = 0;
    autoDump = false;
    lastChild = { kill: jest.fn() };
    processor = new BackupsProcessor(backups as never, redis as never, storage as never, { getOrThrow: () => 'postgres://x' } as never);
  });
  afterEach(() => jest.useRealTimers());

  it('a reaped worker (markRunning -> BackupNotActiveError) leaves a NEWER backup\'s flag alone', async () => {
    const { BackupNotActiveError } = jest.requireActual('./backups.service') as typeof import('./backups.service');
    store.set(RedisKeys.maintenanceWrites, 'newer');
    backups.markRunning.mockRejectedValue(new BackupNotActiveError('old'));
    await expect(processor.process({ data: { backupId: 'old' } } as never)).resolves.toBeUndefined();
    expect(store.get(RedisKeys.maintenanceWrites)).toBe('newer'); // not overwritten, not deleted
  });

  it('it does not take over a flag held by another backup, and its heartbeat does not clobber it either', async () => {
    store.set(RedisKeys.maintenanceWrites, 'other');
    const warn = jest.spyOn((processor as unknown as { logger: { warn: (m: string) => void } }).logger, 'warn').mockImplementation(() => undefined);
    const run = processor.process({ data: { backupId: 'mine' } } as never);
    await until(() => dumpCb !== undefined, 'pg_dump started (mine)');
    await jest.advanceTimersByTimeAsync(MAINTENANCE_HEARTBEAT_MS * 3);
    expect(store.get(RedisKeys.maintenanceWrites)).toBe('other');
    dumpCb!(new Error('stop'));
    await expect(run).rejects.toThrow('stop');
    expect(store.get(RedisKeys.maintenanceWrites)).toBe('other'); // finally does not delete someone else's flag
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/held by another backup/));
  });

  it('it sets, refreshes and deletes its own flag (absent -> own -> gone)', async () => {
    const run = processor.process({ data: { backupId: 'mine' } } as never);
    await until(() => dumpCb !== undefined, 'pg_dump started (mine2)');
    expect(store.get(RedisKeys.maintenanceWrites)).toBe('mine');
    await jest.advanceTimersByTimeAsync(MAINTENANCE_HEARTBEAT_MS * 2);
    expect(store.get(RedisKeys.maintenanceWrites)).toBe('mine');
    dumpCb!(new Error('stop'));
    await expect(run).rejects.toThrow('stop');
    expect(store.has(RedisKeys.maintenanceWrites)).toBe(false);
  });
});
