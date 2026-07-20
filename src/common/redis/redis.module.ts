import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import Redis from 'ioredis';
import { MemoryStore } from '../../infra/memory/memory.store';

export type RedisBackend = 'memory' | 'ioredis';

export function resolveRedisBackend(): RedisBackend {
  const raw = (process.env.REDIS_BACKEND ?? 'memory').toLowerCase();
  if (raw === 'ioredis' || raw === 'redis') return 'ioredis';
  return 'memory';
}

/**
 * Redis-shaped client for OTP / rate limits.
 * - Default: MemoryStore (`REDIS_BACKEND=memory`)
 * - Production OTP: `REDIS_BACKEND=ioredis` + `REDIS_URL` (connect on module init)
 * - Tests: stay on memory unless `REDIS_E2E=1` (Testcontainers)
 *
 * When backend is ioredis and Redis is not connected, operations throw
 * `REDIS_UNAVAILABLE` unless `REDIS_FALLBACK_MEMORY=1`.
 */
@Injectable()
export class RedisClientService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisClientService.name);
  private readonly backend: RedisBackend;
  private readonly allowMemoryFallback: boolean;
  private redis: Redis | null = null;
  private connected = false;

  constructor(private readonly store: MemoryStore) {
    this.backend = resolveRedisBackend();
    this.allowMemoryFallback =
      this.backend === 'memory' || process.env.REDIS_FALLBACK_MEMORY === '1';
  }

  getBackend(): RedisBackend {
    return this.backend;
  }

  /** True when commands go to a live ioredis connection. */
  isIoredisActive(): boolean {
    return this.backend === 'ioredis' && this.connected && this.redis != null;
  }

  async onModuleInit(): Promise<void> {
    if (this.backend !== 'ioredis') {
      this.logger.debug('REDIS_BACKEND=memory — OTP uses MemoryStore');
      return;
    }
    if (process.env.NODE_ENV === 'test' && process.env.REDIS_E2E !== '1') {
      this.logger.debug('test env without REDIS_E2E — skip ioredis connect');
      return;
    }
    await this.connect(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379');
  }

  /** Explicit connect (Testcontainers / scripts). */
  async connect(url: string): Promise<void> {
    await this.cleanupRedis();
    const client = new Redis(url, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: 10_000,
    });
    try {
      await client.connect();
      await client.ping();
      this.redis = client;
      this.connected = true;
      this.logger.log(`ioredis connected (${url.replace(/:[^:@/]+@/, ':***@')})`);
    } catch (err) {
      await client.quit().catch(() => undefined);
      this.redis = null;
      this.connected = false;
      this.logger.warn(`ioredis connect failed: ${(err as Error).message}`);
      if (!this.allowMemoryFallback) {
        throw new ServiceUnavailableException({
          code: 'REDIS_UNAVAILABLE',
          message: 'Redis is required but not available',
        });
      }
      this.logger.warn('falling back to MemoryStore for Redis ops (REDIS_FALLBACK_MEMORY=1)');
    }
  }

  private useRedis(): boolean {
    return this.isIoredisActive();
  }

  private assertReadable(): void {
    if (this.backend === 'ioredis' && !this.useRedis() && !this.allowMemoryFallback) {
      throw new ServiceUnavailableException({
        code: 'REDIS_UNAVAILABLE',
        message: 'Redis is required but not available',
      });
    }
  }

  async get(key: string): Promise<string | null> {
    this.assertReadable();
    if (this.useRedis()) {
      return this.redis!.get(key);
    }
    const challenge = this.store.otp.get(key);
    if (!challenge) {
      // Wallet PIN OTP and other JSON blobs may use the same map shape via set()
      return null;
    }
    if (challenge.expiresAt.getTime() < Date.now()) {
      this.store.otp.delete(key);
      return null;
    }
    return JSON.stringify(challenge);
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.assertReadable();
    if (this.useRedis()) {
      await this.redis!.set(key, value, 'EX', ttlSeconds);
      return;
    }
    const parsed = JSON.parse(value) as Record<string, unknown>;
    parsed.expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    this.store.otp.set(key, parsed as never);
  }

  async del(key: string): Promise<void> {
    this.assertReadable();
    if (this.useRedis()) {
      await this.redis!.del(key);
      return;
    }
    this.store.otp.delete(key);
    this.store.kv.delete(key);
  }

  /** Opaque string KV (refresh tokens, etc.) — does not parse JSON into OTP map. */
  async kvSet(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.assertReadable();
    if (this.useRedis()) {
      await this.redis!.set(key, value, 'EX', Math.max(1, Math.floor(ttlSeconds)));
      return;
    }
    this.store.kv.set(key, {
      value,
      expiresAt: Date.now() + ttlSeconds * 1000,
    });
  }

  async kvGet(key: string): Promise<string | null> {
    this.assertReadable();
    if (this.useRedis()) {
      return this.redis!.get(key);
    }
    const row = this.store.kv.get(key);
    if (!row) return null;
    if (row.expiresAt < Date.now()) {
      this.store.kv.delete(key);
      return null;
    }
    return row.value;
  }

  async setAdd(key: string, member: string): Promise<void> {
    this.assertReadable();
    if (this.useRedis()) {
      await this.redis!.sadd(key, member);
      return;
    }
    let set = this.store.sets.get(key);
    if (!set) {
      set = new Set();
      this.store.sets.set(key, set);
    }
    set.add(member);
  }

  async setMembers(key: string): Promise<string[]> {
    this.assertReadable();
    if (this.useRedis()) {
      return this.redis!.smembers(key);
    }
    return [...(this.store.sets.get(key) ?? [])];
  }

  async setRemove(key: string, member: string): Promise<void> {
    this.assertReadable();
    if (this.useRedis()) {
      await this.redis!.srem(key, member);
      return;
    }
    this.store.sets.get(key)?.delete(member);
  }

  async setDelete(key: string): Promise<void> {
    this.assertReadable();
    if (this.useRedis()) {
      await this.redis!.del(key);
      return;
    }
    this.store.sets.delete(key);
  }

  async incrWithTtl(key: string, ttlSeconds: number): Promise<number> {
    this.assertReadable();
    if (this.useRedis()) {
      const count = await this.redis!.incr(key);
      if (count === 1) {
        await this.redis!.expire(key, ttlSeconds);
      }
      return count;
    }
    const now = Date.now();
    const existing = this.store.rateLimits.get(key);
    if (!existing || existing.resetAt < now) {
      this.store.rateLimits.set(key, { count: 1, resetAt: now + ttlSeconds * 1000 });
      return 1;
    }
    existing.count += 1;
    return existing.count;
  }

  async onModuleDestroy(): Promise<void> {
    await this.cleanupRedis();
  }

  private async cleanupRedis(): Promise<void> {
    if (this.redis) {
      await this.redis.quit().catch(() => undefined);
      this.redis = null;
    }
    this.connected = false;
  }
}
