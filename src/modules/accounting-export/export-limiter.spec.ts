import Redis from 'ioredis';
import { InMemoryExportLimiter, RedisExportLimiter } from './export-limiter';

describe('InMemoryExportLimiter (leases)', () => {
  it('caps per user and globally; a release frees only its own lease; renew re-takes a lost lease only when there is room', async () => {
    const l = new InMemoryExportLimiter();
    l.perUser = 2;
    l.global = 3;
    const a1 = await l.acquire('a');
    const a2 = await l.acquire('a');
    await expect(l.acquire('a')).rejects.toMatchObject({ status: 429 });
    await l.acquire('b');
    await expect(l.acquire('c')).rejects.toMatchObject({ status: 429 }); // global 3
    await l.release('a', a1);
    await l.release('a', a1); // twice: no double decrement
    expect(l.size).toBe(2);
    const c1 = await l.acquire('c');
    expect(await l.renew('a', a2)).toBe(true);
    await l.release('a', a2);
    expect(await l.renew('a', a2)).toBe(true); // lost lease, room: re-taken
    await l.release('a', a2);
    await l.release('c', c1);
    expect(await l.renew('zz', 'unknown')).toBe(true);
    await l.release('zz', 'unknown');
    expect(l.size).toBe(1); // only b's
  });
});

const fakeRedis = (evalImpl: () => Promise<unknown>) =>
  ({ raw: { eval: evalImpl } }) as never;

describe('RedisExportLimiter timeouts (black-holed Redis, no real Redis needed)', () => {
  it('acquire fails closed with 503 within the timeout; release and renew never hang', async () => {
    const l = new RedisExportLimiter(
      fakeRedis(() => new Promise(() => undefined)),
    );
    l.timeoutMs = 150;
    const t0 = Date.now();
    await expect(l.acquire('u')).rejects.toMatchObject({ status: 503 });
    expect(Date.now() - t0).toBeLessThan(1500);
    const t1 = Date.now();
    await l.release('u', 'lease');
    expect(await l.renew('u', 'lease')).toBe(true); // unreachable: keep going, retry on the next beat
    expect(Date.now() - t1).toBeLessThan(1500);
  });

  it('Redis refusing the command is a 503 too', async () => {
    const l = new RedisExportLimiter(
      fakeRedis(() => Promise.reject(new Error('ECONNREFUSED'))),
    );
    await expect(l.acquire('u')).rejects.toMatchObject({ status: 503 });
  });
});

/** The Lua scripts and keys on a REAL Redis (gated on TEST_REDIS_URL), unique key prefix per run. */
const URL = process.env.TEST_REDIS_URL;
(URL ? describe : describe.skip)(
  'RedisExportLimiter (real Redis, leases)',
  () => {
    let r: Redis;
    let l: RedisExportLimiter;
    const run = `t${process.pid}${Math.random().toString(36).slice(2, 8)}`;
    const user = `u-${run}`;
    const other = `o-${run}`;
    const gKey = () => `${l.prefix}global`;
    const uKey = (u: string) => `${l.prefix}user:${u}`;

    beforeAll(() => {
      r = new Redis(URL as string);
      l = new RedisExportLimiter({ raw: r } as never);
      l.prefix = `export:lease:${run}:`;
    });
    afterAll(async () => {
      const keys = await r.keys(`${l.prefix}*`);
      if (keys.length) await r.del(...keys);
      await r.quit();
    });
    beforeEach(async () => {
      process.env.ACCOUNTING_EXPORT_MAX_CONCURRENT_GLOBAL = '3';
      process.env.ACCOUNTING_EXPORT_LEASE_SECONDS = '120';
      const keys = await r.keys(`${l.prefix}*`);
      if (keys.length) await r.del(...keys);
    });
    afterEach(() => {
      delete process.env.ACCOUNTING_EXPORT_MAX_CONCURRENT_GLOBAL;
      delete process.env.ACCOUNTING_EXPORT_LEASE_SECONDS;
    });

    it('2 per user, global cap from the env, a refused acquire leaves nothing behind', async () => {
      await l.acquire(user);
      await l.acquire(user);
      await expect(l.acquire(user)).rejects.toMatchObject({ status: 429 });
      expect(await r.zcard(uKey(user))).toBe(2);
      expect(await r.zcard(gKey())).toBe(2);
      await l.acquire(other);
      await expect(l.acquire(`${other}-x`)).rejects.toMatchObject({
        status: 429,
      }); // global 3
      expect(await r.zcard(gKey())).toBe(3);
      expect(await r.exists(uKey(`${other}-x`))).toBe(0);
    });

    it('release removes only its own lease (a double release, or one for a stranger, changes nothing); concurrent acquires never exceed the cap', async () => {
      const results = await Promise.allSettled(
        Array.from({ length: 10 }, () => l.acquire(user)),
      );
      const ids = results
        .filter(
          (x): x is PromiseFulfilledResult<string> => x.status === 'fulfilled',
        )
        .map((x) => x.value);
      expect(ids).toHaveLength(2);
      await l.release(user, ids[0]);
      await l.release(user, ids[0]);
      await l.release(user, 'not-a-lease');
      expect(await r.zcard(uKey(user))).toBe(1);
      expect(await r.zcard(gKey())).toBe(1);
      await l.release(user, ids[1]);
      expect(await r.zcard(gKey())).toBe(0);
    });

    it('a leaked lease expires on its own even while other traffic continues; a renewed one does not', async () => {
      process.env.ACCOUNTING_EXPORT_LEASE_SECONDS = '1';
      const leaked = await l.acquire(user);
      const kept = await l.acquire(user);
      await new Promise((res) => setTimeout(res, 600));
      expect(await l.renew(user, kept)).toBe(true); // heartbeat
      await new Promise((res) => setTimeout(res, 700)); // `leaked` is past its second, `kept` was renewed
      const fresh = await l.acquire(user); // would be refused at 2 live leases: the leaked one is gone
      expect(await r.zscore(uKey(user), leaked)).toBeNull();
      expect(await r.zscore(uKey(user), kept)).not.toBeNull();
      await l.release(user, fresh);
      await l.release(user, kept);
    });

    it('a flushed store: renew re-takes the lease only while there is room (never above the cap)', async () => {
      const mine = await l.acquire(user);
      await r.del(uKey(user), gKey()); // FLUSHALL equivalent for our keys
      // others fill the capacity meanwhile
      await l.acquire(other);
      await l.acquire(`${other}2`);
      await l.acquire(`${other}3`).catch(() => undefined);
      expect(await l.renew(user, mine)).toBe(false); // global 3 is full: refused, the export must stop
      await r.del(gKey());
      expect(await l.renew(user, mine)).toBe(true); // room again: re-taken
      expect(await r.zscore(uKey(user), mine)).not.toBeNull();
    });

    it('sets a key TTL as well (an abandoned user key disappears)', async () => {
      await l.acquire(user);
      expect(await r.pttl(uKey(user))).toBeGreaterThan(0);
      expect(await r.pttl(gKey())).toBeGreaterThan(0);
    });
  },
);
