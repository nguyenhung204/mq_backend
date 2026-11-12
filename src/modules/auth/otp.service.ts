import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomInt } from 'crypto';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { RedisKeys } from '../../common/constants/redis-keys';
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
    await this.assertOtp(pending.otpHash, otp);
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
    this.logDevOtp(email, otp, 'password-reset');
  }

  async verifyPasswordResetOtp(email: string, otp: string): Promise<void> {
    const pending = await this.redis.getJson<PendingPasswordReset>(
      RedisKeys.passwordResetOtp(email),
    );
    if (!pending) {
      throw new InvalidOtpException();
    }
    await this.assertOtpLimited(
      'password-reset-otp',
      email.toLowerCase(),
      pending.otpHash,
      otp,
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
    await this.assertOtp(pending.otpHash, otp);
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
    scope: 'wallet-pin-otp' | 'password-reset-otp',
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
