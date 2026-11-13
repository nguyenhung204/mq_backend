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
jest.mock('child_process', () => ({
  execFile: (cmd: string, args: string[], cb: (e: Error | null, o?: unknown) => void) => {
    if (args.includes('--version')) {
      cb(null, { stdout: 'pg_dump 16' });
    } else {
      dumpCb = cb;
    }
  },
}));
jest.mock('fs/promises', () => ({
  mkdir: jest.fn().mockResolvedValue(undefined),
  rm: jest.fn().mockResolvedValue(undefined),
  readFile: jest.fn(),
  stat: jest.fn(),
}));

describe('BackupsProcessor maintenance flag (S2)', () => {
  const redis = { raw: { set: jest.fn() }, del: jest.fn() };
  const backups = {
    markRunning: jest.fn(),
    markFailed: jest.fn(),
    updateProgress: jest.fn(),
  };
  const config = { getOrThrow: () => 'postgres://x' };
  let processor: BackupsProcessor;

  beforeEach(() => {
    jest.useFakeTimers();
    redis.raw.set.mockReset().mockResolvedValue('OK');
    redis.del.mockReset().mockResolvedValue(1);
    backups.markRunning.mockReset().mockResolvedValue(undefined);
    backups.markFailed.mockReset().mockResolvedValue(undefined);
    dumpCb = undefined;
    processor = new BackupsProcessor(backups as never, redis as never, {} as never, config as never);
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
