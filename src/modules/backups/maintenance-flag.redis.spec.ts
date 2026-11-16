import Redis from 'ioredis';

jest.mock('archiver', () => ({ ZipArchive: jest.fn() }));
jest.mock('@nestjs/bullmq', () => ({
  Processor: () => () => undefined,
  InjectQueue: () => () => undefined,
  WorkerHost: class {},
}));

import { MAINTENANCE_DEL_SCRIPT, MAINTENANCE_SET_SCRIPT } from './backups.processor';

/** The Lua scripts of the owner-aware maintenance flag on a REAL Redis. Gated on TEST_REDIS_URL. */
const URL = process.env.TEST_REDIS_URL;
(URL ? describe : describe.skip)('maintenance flag scripts on real Redis (F19)', () => {
  let r: Redis;
  const key = `test:maintenance:${process.pid}:${Math.random().toString(36).slice(2, 8)}`;
  const set = (id: string) => r.eval(MAINTENANCE_SET_SCRIPT, 1, key, id, '60');
  const del = (id: string) => r.eval(MAINTENANCE_DEL_SCRIPT, 1, key, id);

  beforeAll(() => {
    r = new Redis(URL as string);
  });
  afterAll(async () => {
    await r.del(key);
    await r.quit();
  });
  beforeEach(async () => {
    await r.del(key);
  });

  it('SET takes an absent key, refreshes an own key with a TTL, and refuses a key held by another backup', async () => {
    expect(await set('a')).toBe(1);
    expect(await r.get(key)).toBe('a');
    const ttl = await r.ttl(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);
    expect(await set('a')).toBe(1); // refresh
    expect(await set('b')).toBe(0); // someone else's
    expect(await r.get(key)).toBe('a');
  });

  it('DEL removes only the caller\'s own flag', async () => {
    await set('a');
    expect(await del('b')).toBe(0);
    expect(await r.get(key)).toBe('a');
    expect(await del('a')).toBe(1);
    expect(await r.get(key)).toBeNull();
    expect(await del('a')).toBe(0); // absent
  });
});
