import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomInt } from 'crypto';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { RedisKeys } from '../../common/constants/redis-keys';
import { ipBucket } from '../../common/net/ip-bucket';
import { getRequestActorIp } from '../../common/request-context';
import {
  InvalidOtpException,
  RegistrationNotFoundException,
} from '../../common/errors/domain.exceptions';
import { AttemptLimiterService } from '../../infra/redis/attempt-limiter.service';
import { RedisService } from '../../infra/redis/redis.service';
import { PasswordService } from './password.service';

export interface PendingRegistration {
  passwordHash: string;
  otpHash: string;
  fullName: string | null;
  referrerCode: string | null;
}

export interface PendingPasswordReset {
  otpHash: string;
}

export interface PendingEmailChange {
  newEmail: string;
  otpHash: string;
}

export interface PendingWalletPin {
  otpHash: string;
}

/** Counter scope for total wrong attempts against one pending code. */
const OTP_BURN_SCOPE = 'otp-burn';
/** Wrong attempts (any IP) after which a pending public OTP is deleted. */
export const OTP_BURN_AFTER = 10;
/** Code requests allowed per email and kind per hour. */
export const OTP_REQUEST_MAX_PER_WINDOW = 5;
export const OTP_REQUEST_WINDOW_SECONDS = 60 * 60;

@Injectable()
export class OtpService {
  private readonly ttlSeconds: number;
  private readonly logPlaintext: boolean;

  constructor(
    private readonly redis: RedisService,
    private readonly passwordService: PasswordService,
    private readonly config: ConfigService,
    @InjectPinoLogger(OtpService.name)
    private readonly logger: PinoLogger,
    private readonly attempts: AttemptLimiterService,
  ) {
    const ttlMinutes = this.config.get<number>('otp.ttlMinutes') ?? 10;
    this.ttlSeconds = ttlMinutes * 60;
    this.logPlaintext = this.config.get<boolean>('otp.logPlaintext') ?? false;
  }

  generateCode(): string {
    return randomInt(0, 1_000_000).toString().padStart(6, '0');
  }

  getTtlMinutes(): number {
    return Math.floor(this.ttlSeconds / 60);
  }

  async saveRegistrationOtp(
    email: string,
    passwordHash: string,
    otp: string,
    fullName?: string | null,
    referrerCode?: string | null,
  ): Promise<void> {
    const otpHash = await this.passwordService.hash(otp);
    await this.redis.setJson(
      RedisKeys.registerOtp(email),
      {
        passwordHash,
        otpHash,
        fullName: fullName?.trim() || null,
        referrerCode: referrerCode?.trim().toUpperCase() || null,
      } satisfies PendingRegistration,
      this.ttlSeconds,
    );
    await this.attempts.clearCounter(OTP_BURN_SCOPE, `registration:${email}`);
    this.logDevOtp(email, otp, 'register');
  }

  async getPendingRegistration(email: string): Promise<PendingRegistration> {
    const pending = await this.redis.getJson<PendingRegistration>(
      RedisKeys.registerOtp(email),
    );
    if (!pending) {
      throw new RegistrationNotFoundException();
    }
    return pending;
  }

  async verifyRegistrationOtp(
    email: string,
    otp: string,
  ): Promise<
    Pick<PendingRegistration, 'passwordHash' | 'fullName' | 'referrerCode'>
  > {
    const pending = await this.getPendingRegistration(email);
    await this.assertPublicOtp(
      'registration-otp',
      email,
      pending.otpHash,
      otp,
      () => this.clearRegistrationOtp(email),
    );
    return {
      passwordHash: pending.passwordHash,
      fullName: pending.fullName ?? null,
      referrerCode: pending.referrerCode ?? null,
    };
  }

  async clearRegistrationOtp(email: string): Promise<void> {
    await this.redis.del(RedisKeys.registerOtp(email));
  }

  async savePasswordResetOtp(email: string, otp: string): Promise<void> {
    const otpHash = await this.passwordService.hash(otp);
    await this.redis.setJson(
      RedisKeys.passwordResetOtp(email),
      { otpHash } satisfies PendingPasswordReset,
      this.ttlSeconds,
    );
    // a fresh code starts a fresh burn budget
    await this.attempts.clearCounter(OTP_BURN_SCOPE, `password-reset:${email}`);
    this.logDevOtp(email, otp, 'password-reset');
  }

  async verifyPasswordResetOtp(email: string, otp: string): Promise<void> {
    const pending = await this.redis.getJson<PendingPasswordReset>(
      RedisKeys.passwordResetOtp(email),
    );
    if (!pending) {
      throw new InvalidOtpException();
    }
    await this.assertPublicOtp(
      'password-reset-otp',
      email,
      pending.otpHash,
      otp,
      () => this.clearPasswordResetOtp(email),
    );
  }

  async clearPasswordResetOtp(email: string): Promise<void> {
    await this.redis.del(RedisKeys.passwordResetOtp(email));
  }

  async saveEmailChangeOtp(
    userId: string,
    newEmail: string,
    otp: string,
  ): Promise<void> {
    const otpHash = await this.passwordService.hash(otp);
    await this.redis.setJson(
      RedisKeys.emailChangeOtp(userId),
      { newEmail: newEmail.toLowerCase(), otpHash } satisfies PendingEmailChange,
      this.ttlSeconds,
    );
    this.logDevOtp(newEmail, otp, 'email-change');
  }

  async verifyEmailChangeOtp(
    userId: string,
    email: string,
    otp: string,
  ): Promise<string> {
    const pending = await this.redis.getJson<PendingEmailChange>(
      RedisKeys.emailChangeOtp(userId),
    );
    if (!pending || pending.newEmail !== email.toLowerCase()) {
      throw new InvalidOtpException();
    }
    await this.assertOtpLimited('email-change-otp', userId, pending.otpHash, otp);
    return pending.newEmail;
  }

  async clearEmailChangeOtp(userId: string): Promise<void> {
    await this.redis.del(RedisKeys.emailChangeOtp(userId));
  }

  async saveWalletPinOtp(userId: string, otp: string): Promise<void> {
    const otpHash = await this.passwordService.hash(otp);
    await this.redis.setJson(
      RedisKeys.walletPinOtp(userId),
      { otpHash } satisfies PendingWalletPin,
      this.ttlSeconds,
    );
    this.logDevOtp(userId, otp, 'wallet-pin');
  }

  async verifyWalletPinOtp(userId: string, otp: string): Promise<void> {
    const pending = await this.redis.getJson<PendingWalletPin>(
      RedisKeys.walletPinOtp(userId),
    );
    if (!pending) {
      throw new InvalidOtpException();
    }
    await this.assertOtpLimited('wallet-pin-otp', userId, pending.otpHash, otp);
  }

  async clearWalletPinOtp(userId: string): Promise<void> {
    await this.redis.del(RedisKeys.walletPinOtp(userId));
  }

  /** assertOtp with a per-subject failure counter (5 failures -> 15 min lock). */
  private async assertOtpLimited(
    scope: 'wallet-pin-otp' | 'email-change-otp',
    subject: string,
    otpHash: string,
    otp: string,
  ): Promise<void> {
    const attempt = await this.attempts.begin(scope, subject);
    const ok = await this.passwordService.verify(otpHash, otp);
    await this.attempts.finish(scope, subject, ok, attempt, {
      actorId: scope === 'wallet-pin-otp' ? subject : undefined,
    });
    if (!ok) throw new InvalidOtpException();
  }

  /**
   * OTP checks reachable WITHOUT authentication (registration, password
   * reset). A lock keyed by email alone would let anyone who knows the email
   * lock the real owner out (SEC-P2-02), so:
   *  - the 5-failures/15-min lock is per (email, client IP): an attacker only
   *    locks themselves out;
   *  - brute force across many IPs is bounded per code instead: after
   *    OTP_BURN_AFTER wrong attempts in total the pending code is deleted and
   *    must be requested again. That costs the owner one re-request, never a
   *    lockout, and caps a guess budget at OTP_BURN_AFTER / 1,000,000 per code.
   */
  private async assertPublicOtp(
    scope: 'registration-otp' | 'password-reset-otp',
    email: string,
    otpHash: string,
    otp: string,
    burn: () => Promise<void>,
  ): Promise<void> {
    const lower = email.toLowerCase();
    const subject = `${lower}|${ipBucket(getRequestActorIp())}`;
    const attempt = await this.attempts.begin(scope, subject);
    // Reserve the per-code burn slot BEFORE the slow hash check (atomic INCR),
    // so a parallel burst cannot verify more than OTP_BURN_AFTER guesses.
    const burnKey = `${scope === 'registration-otp' ? 'registration' : 'password-reset'}:${lower}`;
    const slot = await this.attempts.countFailure(
      OTP_BURN_SCOPE,
      burnKey,
      this.ttlSeconds,
    );
    if (slot > OTP_BURN_AFTER) {
      await burn();
      throw new InvalidOtpException();
    }
    const ok = await this.passwordService.verify(otpHash, otp);
    await this.attempts.finish(scope, subject, ok, attempt, { email: lower });
    if (ok) {
      await this.attempts.clearCounter(OTP_BURN_SCOPE, burnKey);
      return;
    }
    if (slot >= OTP_BURN_AFTER) await burn();
    throw new InvalidOtpException();
  }

  /**
   * Per-email cap on how many codes can be requested (registration start /
   * resend, forgot-password). Bounds how often a code can be replaced and so
   * the total guess/burn budget. Callers answer identically whether or not
   * this returns false (no enumeration, no signal to an attacker).
   */
  async allowCodeRequest(
    kind: 'registration' | 'password-reset',
    email: string,
  ): Promise<boolean> {
    const n = await this.attempts.countFailure(
      'otp-request',
      `${kind}:${email.toLowerCase()}`,
      OTP_REQUEST_WINDOW_SECONDS,
    );
    return n <= OTP_REQUEST_MAX_PER_WINDOW;
  }

  private async assertOtp(otpHash: string, otp: string): Promise<void> {
    const ok = await this.passwordService.verify(otpHash, otp);
    if (!ok) {
      throw new InvalidOtpException();
    }
  }

  private logDevOtp(email: string, otp: string, kind: string): void {
    if (!this.logPlaintext) {
      return;
    }
    this.logger.warn(
      {
        email,
        otp,
        kind,
        note: 'OTP_LOG_PLAINTEXT=1 — disable in production',
      },
      `[OtpService] Dev OTP (${kind}) for ${email}: ${otp}`,
    );
  }
}
