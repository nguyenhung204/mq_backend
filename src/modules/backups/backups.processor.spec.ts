import { RedisKeys } from '../../common/constants/redis-keys';
import {
  BackupsProcessor,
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
  },
}));
jest.mock('fs/promises', () => ({
  mkdir: jest.fn().mockResolvedValue(undefined),
  rm: jest.fn().mockResolvedValue(undefined),
  stat: jest.fn().mockResolvedValue({ size: 100 }),
}));
jest.mock('fs', () => ({
  ...jest.requireActual('fs'),
  createReadStream: jest.fn(),
  createWriteStream: jest.fn(),
}));

describe('BackupsProcessor maintenance flag (S2)', () => {
  const redis = { raw: { set: jest.fn() }, del: jest.fn() };
  const backups = {
    markRunning: jest.fn(),
    markFailed: jest.fn(),
    updateProgress: jest.fn(),
  };
  const config = { getOrThrow: () => 'postgres://x' };
  const storage = { uploadObjectStream: jest.fn(), uploadObject: jest.fn() };
  let processor: BackupsProcessor;

  beforeEach(() => {
    jest.useFakeTimers();
    redis.raw.set.mockReset().mockResolvedValue('OK');
    redis.del.mockReset().mockResolvedValue(1);
    backups.markRunning.mockReset().mockResolvedValue(undefined);
    backups.markFailed.mockReset().mockResolvedValue(undefined);
    dumpCb = undefined;
    spawned.length = 0;
    autoDump = false;
    processor = new BackupsProcessor(backups as never, redis as never, storage as never, config as never);
  });
  afterEach(() => jest.useRealTimers());

  it('sets the flag with a TTL, refreshes it while running, clears it in finally', async () => {
    const run = processor.process({ data: { backupId: 'b1' } } as never);
    await jest.advanceTimersByTimeAsync(0);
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
    await jest.advanceTimersByTimeAsync(0);
    redis.raw.set.mockRejectedValue(new Error('redis blip'));
    await jest.advanceTimersByTimeAsync(MAINTENANCE_HEARTBEAT_MS);
    dumpCb!(new Error('stop'));
    await expect(run).rejects.toThrow('stop');
    expect(redis.del).toHaveBeenCalled();
  });

  it('an in-flight heartbeat lands before the delete (flag cannot be re-armed after the run)', async () => {
    const run = processor.process({ data: { backupId: 'b3' } } as never);
    await jest.advanceTimersByTimeAsync(0);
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
    await jest.advanceTimersByTimeAsync(0);
    expect(order).toEqual([]); // delete is waiting for the pending set
    finishBeat();
    await expect(run).rejects.toThrow('boom');
    expect(order).toEqual(['set', 'del']);
  });
});

describe('BackupsProcessor dump and upload (X-06)', () => {
  const redis = { raw: { set: jest.fn() }, del: jest.fn() };
  const backups = {
    markRunning: jest.fn(),
    markFailed: jest.fn(),
    markSuccess: jest.fn(),
    updateProgress: jest.fn(),
  };
  const storage = { uploadObjectStream: jest.fn(), uploadObject: jest.fn() };
  const URL_WITH_PW = 'postgres://dbuser:s3cr%40t-pw@db.internal:6543/mqdb?sslmode=require';
  const config = { getOrThrow: () => URL_WITH_PW };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fsp = require('fs/promises') as { rm: jest.Mock; stat: jest.Mock };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as { createReadStream: jest.Mock };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Readable } = require('stream') as typeof import('stream');
  let processor: BackupsProcessor;

  beforeEach(() => {
    autoDump = true;
    dumpCb = undefined;
    spawned.length = 0;
    redis.raw.set.mockReset().mockResolvedValue('OK');
    redis.del.mockReset().mockResolvedValue(1);
    for (const f of Object.values(backups)) f.mockReset().mockResolvedValue(undefined);
    storage.uploadObjectStream.mockReset().mockResolvedValue(undefined);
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

    fsp.stat.mockReset().mockResolvedValueOnce({ size: 10 }).mockResolvedValue({ size: 5000 });
    fsp.rm.mockClear();
    await expect(processor.process({ data: { backupId: 'b6' } } as never)).rejects.toThrow(/archive is 5000/);
    expect(storage.uploadObjectStream).not.toHaveBeenCalled();
    expect(fsp.rm).toHaveBeenCalled();
  });

  it('pg_dump failure never leaks the password through the thrown error or markFailed', async () => {
    autoDump = false;
    const run = processor.process({ data: { backupId: 'b7' } } as never);
    while (!dumpCb) await new Promise((r) => setImmediate(r));
    dumpCb(new Error('pg_dump: connection to server failed'));
    await expect(run).rejects.toThrow();
    expect(JSON.stringify(backups.markFailed.mock.calls)).not.toContain('s3cr');
  });
});

import { buildPgEnv } from './pg-env';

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
});
