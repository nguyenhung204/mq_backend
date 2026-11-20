import Redis from 'ioredis';
import { InMemoryExportLimiter, RedisExportLimiter } from './export-limiter';

describe('InMemoryExportLimiter', () => {
  it('caps per user and globally; release gives the slot back; an extra release never goes negative', async () => {
    const l = new InMemoryExportLimiter();
    l.perUser = 2;
    l.global = 3;
    await l.acquire('a');
    await l.acquire('a');
    await expect(l.acquire('a')).rejects.toMatchObject({ status: 429 });
    await l.acquire('b');
    await expect(l.acquire('c')).rejects.toMatchObject({ status: 429 }); // global 3
    await l.release('a');
    await l.acquire('c');
    for (const u of ['a', 'b', 'c', 'c', 'c', 'a']) await l.release(u);
    expect(l.size).toBe(0);
  });
});

/** The Lua scripts and keys on a REAL Redis (gated on TEST_REDIS_URL). */
const URL = process.env.TEST_REDIS_URL;
(URL ? describe : describe.skip)('RedisExportLimiter (real Redis)', () => {
  let r: Redis;
  let l: RedisExportLimiter;
  const user = `u-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const other = `${user}-o`;
  beforeAll(() => {
    r = new Redis(URL as string);
    l = new RedisExportLimiter({ raw: r } as never);
  });
  afterAll(async () => {
    await r.quit();
  });
  beforeEach(async () => {
    process.env.ACCOUNTING_EXPORT_MAX_CONCURRENT_GLOBAL = '3';
    await r.del(
      `export:active:user:${user}`,
      `export:active:user:${other}`,
      'export:active:global',
    );
  });
  afterEach(() => {
    delete process.env.ACCOUNTING_EXPORT_MAX_CONCURRENT_GLOBAL;
  });

  it('2 per user, global cap from ACCOUNTING_EXPORT_MAX_CONCURRENT_GLOBAL, a refused acquire leaves no counter behind', async () => {
    await l.acquire(user);
    await l.acquire(user);
    await expect(l.acquire(user)).rejects.toMatchObject({ status: 429 });
    expect(await r.get(`export:active:user:${user}`)).toBe('2');
    expect(await r.get('export:active:global')).toBe('2');
    await l.acquire(other);
    await expect(l.acquire(`${other}-x`)).rejects.toMatchObject({
      status: 429,
    }); // global 3
    expect(await r.get('export:active:global')).toBe('3');
    expect(await r.exists(`export:active:user:${other}-x`)).toBe(0);
  });

  it('release frees one slot, never below zero, and removes empty counters; concurrent acquires never exceed the cap', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => l.acquire(user)),
    );
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(2);
    await l.release(user);
    await l.release(user);
    await l.release(user);
    await l.release(user);
    expect(
      await r.exists(`export:active:user:${user}`, 'export:active:global'),
    ).toBe(0);
  });

  it('every acquire sets a TTL (a crashed process cannot hold a slot forever)', async () => {
    await l.acquire(user);
    const ttl = await r.ttl(`export:active:user:${user}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(900);
    expect(await r.ttl('export:active:global')).toBeGreaterThan(0);
  });

  it('Redis down: fail closed with 503', async () => {
    const dead = new RedisExportLimiter({
      raw: { eval: () => Promise.reject(new Error('ECONNREFUSED')) },
    } as never);
    await expect(dead.acquire(user)).rejects.toMatchObject({ status: 503 });
  });
});
