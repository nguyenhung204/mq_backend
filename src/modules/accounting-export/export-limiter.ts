import { randomUUID } from 'crypto';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { TooManyRequestsException } from '../../common/errors/domain.exceptions';
import { RedisService } from '../../infra/redis/redis.service';

const intEnv = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isInteger(v) && v > 0 ? v : fallback;
};
export const maxConcurrentGlobal = () =>
  intEnv('ACCOUNTING_EXPORT_MAX_CONCURRENT_GLOBAL', 6);
export const maxConcurrentPerUser = () =>
  intEnv('ACCOUNTING_EXPORT_MAX_CONCURRENT_PER_USER', 2);
/** how long a slot lives without a heartbeat; a running export renews it, a leaked slot expires on its own */
export const leaseSeconds = () =>
  intEnv('ACCOUNTING_EXPORT_LEASE_SECONDS', 120);
/** every Redis call of the limiter is bounded: a black-holed Redis must not hang open() or dispose() */
export const LIMITER_REDIS_TIMEOUT_MS = 2000;

const USER_CAP_MSG =
  'You already have exports running; wait for one to finish before starting another';
const GLOBAL_CAP_MSG = 'Too many exports are running; try again in a minute';

/**
 * Concurrent accounting exports (each holds a database snapshot connection while it streams): at most N per
 * user and M in total across ALL API instances. A slot is a LEASE (own id, own expiry) that the running export
 * renews; releasing removes only that lease.
 */
export abstract class ExportLimiter {
  /** Takes a lease or throws (429 over a cap, 503 when the shared store is unreachable: fail closed). Returns the lease id. */
  abstract acquire(userId: string): Promise<string>;
  /**
   * Extends the lease. If it was lost (store flushed, expired) it is re-taken when the caps allow, otherwise
   * false: the caller must stop the export (the cap is never exceeded by a lost lease).
   */
  abstract renew(userId: string, leaseId: string): Promise<boolean>;
  /** Gives the lease back (never throws, never blocks long; an expired lease repairs itself). */
  abstract release(userId: string, leaseId: string): Promise<void>;
}

/** Single-process limiter: unit tests and local runs without Redis. */
export class InMemoryExportLimiter extends ExportLimiter {
  private readonly leases = new Map<string, Set<string>>();
  private total = 0;
  perUser = maxConcurrentPerUser();
  global = maxConcurrentGlobal();

  get size(): number {
    return this.total;
  }

  private take(userId: string, id: string): 'OK' | 'USER' | 'GLOBAL' {
    const set = this.leases.get(userId) ?? new Set<string>();
    if (set.size >= this.perUser) return 'USER';
    if (this.total >= this.global) return 'GLOBAL';
    set.add(id);
    this.leases.set(userId, set);
    this.total += 1;
    return 'OK';
  }

  acquire(userId: string): Promise<string> {
    const id = randomUUID();
    const r = this.take(userId, id);
    if (r === 'USER')
      return Promise.reject(new TooManyRequestsException(USER_CAP_MSG));
    if (r === 'GLOBAL')
      return Promise.reject(new TooManyRequestsException(GLOBAL_CAP_MSG));
    return Promise.resolve(id);
  }

  renew(userId: string, leaseId: string): Promise<boolean> {
    if (this.leases.get(userId)?.has(leaseId)) return Promise.resolve(true);
    return Promise.resolve(this.take(userId, leaseId) === 'OK');
  }

  release(userId: string, leaseId: string): Promise<void> {
    const set = this.leases.get(userId);
    if (set?.delete(leaseId)) {
      this.total -= 1;
      if (!set.size) this.leases.delete(userId);
    }
    return Promise.resolve();
  }
}

/**
 * KEYS: user zset, global zset. ARGV: per-user cap, global cap, lease ms, lease id, user key ttl.
 * Expired leases (score <= now, Redis clock) are dropped first. Atomic: nothing is added when a cap is hit.
 * Returns 0 ok, 1 user cap, 2 global cap.
 */
export const ACQUIRE_SCRIPT = `
local t = redis.call('TIME')
local now = t[1] * 1000 + math.floor(t[2] / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now)
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[1]) then return 1 end
if redis.call('ZCARD', KEYS[2]) >= tonumber(ARGV[2]) then return 2 end
local exp = now + tonumber(ARGV[3])
redis.call('ZADD', KEYS[1], exp, ARGV[4])
redis.call('ZADD', KEYS[2], exp, ARGV[4])
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[3]) * 2)
redis.call('PEXPIRE', KEYS[2], tonumber(ARGV[3]) * 2)
return 0`;

/**
 * Renew: extends an existing lease; a lease that vanished (expired, store flushed) is re-added only if the caps
 * allow it. Returns 1 ok, 0 refused.
 */
export const RENEW_SCRIPT = `
local t = redis.call('TIME')
local now = t[1] * 1000 + math.floor(t[2] / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now)
local exp = now + tonumber(ARGV[3])
if redis.call('ZSCORE', KEYS[1], ARGV[4]) and redis.call('ZSCORE', KEYS[2], ARGV[4]) then
  redis.call('ZADD', KEYS[1], exp, ARGV[4]); redis.call('ZADD', KEYS[2], exp, ARGV[4])
else
  if redis.call('ZSCORE', KEYS[1], ARGV[4]) == false and redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[1]) then return 0 end
  if redis.call('ZSCORE', KEYS[2], ARGV[4]) == false and redis.call('ZCARD', KEYS[2]) >= tonumber(ARGV[2]) then return 0 end
  redis.call('ZADD', KEYS[1], exp, ARGV[4]); redis.call('ZADD', KEYS[2], exp, ARGV[4])
end
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[3]) * 2)
redis.call('PEXPIRE', KEYS[2], tonumber(ARGV[3]) * 2)
return 1`;

export const RELEASE_SCRIPT = `
redis.call('ZREM', KEYS[1], ARGV[1])
redis.call('ZREM', KEYS[2], ARGV[1])
return 1`;

const timeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('redis timeout')), ms);
    t.unref?.();
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });

/** Shared across API instances (Redis sorted sets of leases). */
@Injectable()
export class RedisExportLimiter extends ExportLimiter {
  /** key prefix (tests use a unique one: concurrent runs must not share the global key) */
  prefix = 'export:lease:';
  timeoutMs = LIMITER_REDIS_TIMEOUT_MS;

  constructor(private readonly redis: RedisService) {
    super();
  }

  private keys(userId: string): [string, string] {
    return [`${this.prefix}user:${userId}`, `${this.prefix}global`];
  }

  private async run(
    script: string,
    userId: string,
    args: Array<string | number>,
  ): Promise<unknown> {
    const [u, g] = this.keys(userId);
    return timeout(
      this.redis.raw.eval(script, 2, u, g, ...args.map(String)),
      this.timeoutMs,
    );
  }

  async acquire(userId: string): Promise<string> {
    const id = randomUUID();
    let r: unknown;
    try {
      r = await this.run(ACQUIRE_SCRIPT, userId, [
        maxConcurrentPerUser(),
        maxConcurrentGlobal(),
        leaseSeconds() * 1000,
        id,
      ]);
    } catch {
      throw new ServiceUnavailableException(
        'Export limiter unavailable; retry in a moment',
      );
    }
    if (r === 1) throw new TooManyRequestsException(USER_CAP_MSG);
    if (r === 2) throw new TooManyRequestsException(GLOBAL_CAP_MSG);
    return id;
  }

  async renew(userId: string, leaseId: string): Promise<boolean> {
    try {
      return (
        (await this.run(RENEW_SCRIPT, userId, [
          maxConcurrentPerUser(),
          maxConcurrentGlobal(),
          leaseSeconds() * 1000,
          leaseId,
        ])) === 1
      );
    } catch {
      return true; // store unreachable right now: keep going, the next heartbeat retries (the lease still has time left)
    }
  }

  async release(userId: string, leaseId: string): Promise<void> {
    try {
      const [u, g] = this.keys(userId);
      await timeout(
        this.redis.raw.eval(RELEASE_SCRIPT, 2, u, g, leaseId),
        this.timeoutMs,
      );
    } catch {
      /* the lease expires on its own */
    }
  }
}
