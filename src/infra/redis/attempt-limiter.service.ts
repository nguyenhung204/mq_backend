import { Injectable } from '@nestjs/common';
import { RedisKeys } from '../../common/constants/redis-keys';
import { TooManyRequestsException } from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../logging/audit-logger';
import { RedisService } from './redis.service';

export type AttemptScope =
  | 'wallet-pin'
  | 'wallet-pin-otp'
  | 'password-reset-otp';

export const ATTEMPT_MAX_FAILURES = 5;
export const ATTEMPT_LOCK_SECONDS = 15 * 60;

/** Audit actions (persisted: `wallet.` / `user.` are mutating prefixes). */
const AUDIT_ACTION: Record<AttemptScope, string> = {
  'wallet-pin': 'wallet.pin.verify_failed',
  'wallet-pin-otp': 'wallet.pin_otp.verify_failed',
  'password-reset-otp': 'user.password_reset_otp.verify_failed',
};

/**
 * Per-subject brute-force guard for PIN / OTP checks (N4, M13).
 *
 * Usage around a verification:
 *   const n = await limiter.begin(scope, id);     // 429 while locked
 *   const ok = await verify();
 *   await limiter.finish(scope, id, ok, n);       // success resets, 5th failure locks 15 min
 *
 * The attempt slot is reserved (atomic INCR) BEFORE the slow hash check, so
 * parallel guesses cannot exceed the limit by racing the counter.
 */
@Injectable()
export class AttemptLimiterService {
  constructor(
    private readonly redis: RedisService,
    private readonly audit: AuditLogger,
  ) {}

  async begin(scope: AttemptScope, subject: string): Promise<number> {
    const lockKey = RedisKeys.attemptLock(scope, subject);
    if (await this.redis.get(lockKey)) {
      throw new TooManyRequestsException(
        'Too many failed attempts. Please try again in 15 minutes',
      );
    }
    const key = RedisKeys.attemptCounter(scope, subject);
    const n = await this.redis.raw.incr(key);
    if (n === 1) await this.redis.expire(key, ATTEMPT_LOCK_SECONDS);
    if (n > ATTEMPT_MAX_FAILURES) {
      await this.redis.set(lockKey, '1', ATTEMPT_LOCK_SECONDS);
      throw new TooManyRequestsException(
        'Too many failed attempts. Please try again in 15 minutes',
      );
    }
    return n;
  }

  async finish(
    scope: AttemptScope,
    subject: string,
    ok: boolean,
    attempt: number,
    ctx?: { actorId?: string | null; resourceType?: string },
  ): Promise<void> {
    if (ok) {
      await this.redis.del(RedisKeys.attemptCounter(scope, subject));
      return;
    }
    const locked = attempt >= ATTEMPT_MAX_FAILURES;
    if (locked) {
      await this.redis.set(
        RedisKeys.attemptLock(scope, subject),
        '1',
        ATTEMPT_LOCK_SECONDS,
      );
    }
    this.audit.warn({
      action: AUDIT_ACTION[scope],
      outcome: 'failure',
      actorId: ctx?.actorId ?? undefined,
      resourceType: ctx?.resourceType ?? 'user',
      // audit_logs.resource_id is varchar(64): an email subject goes to meta instead
      resourceId: scope === 'password-reset-otp' ? undefined : subject,
      reason: locked ? 'locked' : 'invalid',
      meta: {
        attempt,
        locked,
        ...(scope === 'password-reset-otp' ? { email: subject } : {}),
      },
    });
  }
}
