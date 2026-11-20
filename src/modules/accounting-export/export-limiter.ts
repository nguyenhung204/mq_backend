import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { RedisService } from '../../infra/redis/redis.service';
import { TooManyRequestsException } from '../../common/errors/domain.exceptions';

export function maxConcurrentGlobal(): number {
  const v = Number(process.env.ACCOUNTING_EXPORT_MAX_CONCURRENT_GLOBAL);
  return Number.isInteger(v) && v > 0 ? v : 6;
}
export function maxConcurrentPerUser(): number {
  const v = Number(process.env.ACCOUNTING_EXPORT_MAX_CONCURRENT_PER_USER);
  return Number.isInteger(v) && v > 0 ? v : 2;
}

/**
 * Concurrent accounting exports (each holds a database snapshot connection while it streams): at most N per
 * user and M in total across ALL API instances.
 */
export abstract class ExportLimiter {
  /** Takes one slot or throws (429 over a cap, 503 when the shared counter is unreachable: fail closed). */
  abstract acquire(userId: string): Promise<void>;
  /** Gives the slot back (never throws; a lost release is repaired by the TTL). */
  abstract release(userId: string): Promise<void>;
}

/** Single-process limiter: unit tests and local runs without Redis. */
export class InMemoryExportLimiter extends ExportLimiter {
  private readonly users = new Map<string, number>();
  private total = 0;
  perUser = maxConcurrentPerUser();
  global = maxConcurrentGlobal();

  get size(): number {
    return this.total;
  }

  acquire(userId: string): Promise<void> {
    const n = this.users.get(userId) ?? 0;
    if (n >= this.perUser)
      return Promise.reject(
        new TooManyRequestsException(
          'You already have exports running; wait for one to finish before starting another',
        ),
      );
    if (this.total >= this.global)
      return Promise.reject(
        new TooManyRequestsException(
          'Too many exports are running; try again in a minute',
        ),
      );
    this.users.set(userId, n + 1);
    this.total += 1;
    return Promise.resolve();
  }

  release(userId: string): Promise<void> {
    const n = this.users.get(userId) ?? 0;
    if (n > 0) {
      this.total -= 1;
      if (n === 1) this.users.delete(userId);
      else this.users.set(userId, n - 1);
    }
    return Promise.resolve();
  }
}

/** INCR the user and the global counter atomically; roll both back when a cap is hit. Returns 0 ok, 1 user cap, 2 global cap. */
export const ACQUIRE_SCRIPT = `
local function undo()
  for i = 1, 2 do
    if tonumber(redis.call('DECR', KEYS[i])) <= 0 then redis.call('DEL', KEYS[i]) end
  end
end
local u = redis.call('INCR', KEYS[1])
local g = redis.call('INCR', KEYS[2])
if u > tonumber(ARGV[1]) then undo(); return 1 end
if g > tonumber(ARGV[2]) then undo(); return 2 end
redis.call('EXPIRE', KEYS[1], ARGV[3]); redis.call('EXPIRE', KEYS[2], ARGV[3])
return 0`;

/** DECR both counters but never below zero (a counter that expired and came back must not go negative). */
export const RELEASE_SCRIPT = `
for i = 1, 2 do
  local v = tonumber(redis.call('GET', KEYS[i]) or '0')
  if v <= 1 then redis.call('DEL', KEYS[i]) else redis.call('DECR', KEYS[i]) end
end
return 1`;

/** Shared across API instances. TTL is the safety net for a crashed process (refreshed by every acquire). */
@Injectable()
export class RedisExportLimiter extends ExportLimiter {
  /** longer than any export can run (statement timeout 120 s, idle timeout 300 s) */
  ttlSeconds = 900;
  constructor(private readonly redis: RedisService) {
    super();
  }

  private userKey(userId: string) {
    return `export:active:user:${userId}`;
  }
  private readonly globalKey = 'export:active:global';

  async acquire(userId: string): Promise<void> {
    let r: unknown;
    try {
      r = await this.redis.raw.eval(
        ACQUIRE_SCRIPT,
        2,
        this.userKey(userId),
        this.globalKey,
        String(maxConcurrentPerUser()),
        String(maxConcurrentGlobal()),
        String(this.ttlSeconds),
      );
    } catch {
      throw new ServiceUnavailableException(
        'Export limiter unavailable; retry in a moment',
      );
    }
    if (r === 1)
      throw new TooManyRequestsException(
        'You already have exports running; wait for one to finish before starting another',
      );
    if (r === 2)
      throw new TooManyRequestsException(
        'Too many exports are running; try again in a minute',
      );
  }

  async release(userId: string): Promise<void> {
    try {
      await this.redis.raw.eval(
        RELEASE_SCRIPT,
        2,
        this.userKey(userId),
        this.globalKey,
      );
    } catch {
      /* the TTL repairs it */
    }
  }
}
