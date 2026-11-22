import { Injectable } from '@nestjs/common';
import { TooManyRequestsException } from '../../common/errors/domain.exceptions';
import { RedisService } from '../../infra/redis/redis.service';
import { SettingsService } from '../settings/settings.service';

const WINDOW_MS = 3_600_000;

/**
 * C4: a per-ACTOR budget for sub-account creations (setting `subAccountCreationsPerHour`, default 30), fixed clock-hour window in
 * Redis, counted for the owner path and the admin path alike. The per-IP throttle alone does not stop one account that
 * rotates addresses. This is NOT a cap on the size of a tree: the client's rule is 100 per account and stays so.
 * Redis down = the creation is refused (fail closed, like the idempotency store the same routes already need).
 */
@Injectable()
export class SubAccountBudgetService {
  now: () => number = () => Date.now();

  constructor(
    private readonly redis: RedisService,
    private readonly settings: SettingsService,
  ) {}

  async consume(actorId: string): Promise<void> {
    const limit = await this.settings.get<number>('subAccountCreationsPerHour');
    const bucket = Math.floor(this.now() / WINDOW_MS);
    const key = `subacc:budget:${actorId}:${bucket}`;
    const n = await this.redis.raw.incr(key);
    if (n === 1) await this.redis.expire(key, Math.ceil((2 * WINDOW_MS) / 1000));
    if (n > limit) {
      throw new TooManyRequestsException(
        `Too many sub-account creations this hour (limit ${limit}); try again in the next hour`,
      );
    }
  }
}
