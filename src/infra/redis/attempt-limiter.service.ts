import { Injectable } from '@nestjs/common';
import { RedisKeys } from '../../common/constants/redis-keys';
import { TooManyRequestsException } from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../logging/audit-logger';
import { RedisService } from './redis.service';

export type AttemptScope =
  | 'wallet-pin'
  | 'wallet-pin-otp'
  | 'password-reset-otp'
  | 'registration-otp'
  | 'email-change-otp'
  | 'change-password';

export const ATTEMPT_MAX_FAILURES = 5;
export const ATTEMPT_LOCK_SECONDS = 15 * 60;

/** Audit actions (persisted: `wallet.` / `user.` are mutating prefixes). */
const AUDIT_ACTION: Record<AttemptScope, string> = {
  'wallet-pin': 'wallet.pin.verify_failed',
  'wallet-pin-otp': 'wallet.pin_otp.verify_failed',
  'password-reset-otp': 'user.password_reset_otp.verify_failed',
  'registration-otp': 'user.registration_otp.verify_failed',
  'email-change-otp': 'user.email_change_otp.verify_failed',
  'change-password': 'user.change_password.verify_failed',
};

/** Scopes whose subject embeds an email (kept out of varchar(64) resource_id). */
const EMAIL_SUBJECT_SCOPES: ReadonlySet<AttemptScope> = new Set([
  'password-reset-otp',
  'registration-otp',
]);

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
    const n = await this.countFailure(scope, subject, ATTEMPT_LOCK_SECONDS);
    if (n > ATTEMPT_MAX_FAILURES) {
      await this.redis.set(lockKey, '1', ATTEMPT_LOCK_SECONDS);
      throw new TooManyRequestsException(
        'Too many failed attempts. Please try again in 15 minutes',
      );
    }
    return n;
  }

  /**
   * Atomically INCR a failure counter that always has a TTL.
   * One MULTI: `SET key 0 EX ttl NX` (creates it with its TTL only if absent),
   * `INCR`, `TTL`. A crash cannot leave a counter without a TTL; a legacy
   * TTL-less counter (-1) is repaired on the next hit.
   */
  async countFailure(
    scope: string,
    subject: string,
    ttlSeconds: number,
  ): Promise<number> {
    const key = RedisKeys.attemptCounter(scope, subject);
    const res = await this.redis.raw
      .multi()
      .set(key, '0', 'EX', ttlSeconds, 'NX')
      .incr(key)
      .ttl(key)
      .exec();
    const n = Number(res?.[1]?.[1]);
    if (!res || res[1]?.[0] || !Number.isFinite(n)) {
      throw new Error('attempt counter unavailable');
    }
    if (Number(res[2]?.[1]) === -1) await this.redis.expire(key, ttlSeconds);
    return n;
  }

  /** Drop a counter (e.g. when the secret it guards is replaced). */
  async clearCounter(scope: string, subject: string): Promise<void> {
    await this.redis.del(RedisKeys.attemptCounter(scope, subject));
  }

  async finish(
    scope: AttemptScope,
    subject: string,
    ok: boolean,
    attempt: number,
    ctx?: {
      actorId?: string | null;
      resourceType?: string;
      email?: string;
    },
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
      resourceId: EMAIL_SUBJECT_SCOPES.has(scope) ? undefined : subject,
      reason: locked ? 'locked' : 'invalid',
      meta: {
        attempt,
        locked,
        ...(EMAIL_SUBJECT_SCOPES.has(scope)
          ? { email: ctx?.email ?? subject }
          : {}),
      },
    });
  }
}
