import { Injectable } from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'crypto';
import * as argon2 from 'argon2';
import { RedisClientService } from '../../common/redis/redis.module';
import { MemoryStore, OtpChallenge } from '../../infra/memory/memory.store';
import { badRequest, conflict } from '../../common/errors/http.exceptions';

const MAX_ATTEMPTS = 5;
const DEFAULT_TTL_MINUTES = Number(process.env.OTP_TTL_MINUTES ?? 10);

@Injectable()
export class OtpService {
  constructor(
    private readonly redis: RedisClientService,
    private readonly store: MemoryStore,
  ) {}

  private key(purpose: OtpChallenge['purpose'], email: string): string {
    return `otp:${purpose}:${email.toLowerCase()}`;
  }

  private hashCode(code: string): string {
    return createHash('sha256').update(code).digest('hex');
  }

  /** Returns plaintext OTP for delivery via mail queue (tests can read mailJobs). */
  async createChallenge(input: {
    purpose: OtpChallenge['purpose'];
    email: string;
    payload: Record<string, unknown>;
    ttlMinutes?: number;
  }): Promise<{ code: string }> {
    const email = input.email.trim().toLowerCase();
    const rateKey = `otp-rate:${input.purpose}:${email}`;
    const count = await this.redis.incrWithTtl(rateKey, 60 * 60);
    if (count > 5) {
      throw badRequest('OTP_RATE_LIMITED', 'Too many OTP requests. Try again later.');
    }

    const code = String(Math.floor(100000 + Math.random() * 900000));
    const ttl = (input.ttlMinutes ?? DEFAULT_TTL_MINUTES) * 60;
    const challenge: OtpChallenge = {
      purpose: input.purpose,
      email,
      codeHash: this.hashCode(code),
      payload: input.payload,
      attempts: 0,
      maxAttempts: MAX_ATTEMPTS,
      expiresAt: new Date(Date.now() + ttl * 1000),
    };
    await this.redis.set(this.key(input.purpose, email), JSON.stringify(challenge), ttl);
    if (process.env.OTP_LOG_PLAINTEXT === '1' && process.env.NODE_ENV !== 'test') {
      // Dev Swagger: OTP visible without email
      // eslint-disable-next-line no-console
      console.log(`[OTP_LOG] purpose=${input.purpose} email=${email} code=${code}`);
    }
    return { code };
  }

  async verify(
    purpose: OtpChallenge['purpose'],
    email: string,
    code: string,
  ): Promise<OtpChallenge> {
    const normalized = email.trim().toLowerCase();
    const key = this.key(purpose, normalized);
    const raw = await this.redis.get(key);
    if (!raw) {
      throw badRequest('OTP_INVALID', 'Invalid or expired OTP');
    }
    const challenge = JSON.parse(raw) as OtpChallenge;
    challenge.expiresAt = new Date(challenge.expiresAt);
    if (challenge.expiresAt.getTime() < Date.now()) {
      await this.redis.del(key);
      throw badRequest('OTP_INVALID', 'Invalid or expired OTP');
    }
    if (challenge.attempts >= challenge.maxAttempts) {
      await this.redis.del(key);
      throw badRequest('OTP_INVALID', 'Invalid or expired OTP');
    }
    if (this.hashCode(code) !== challenge.codeHash) {
      challenge.attempts += 1;
      const remainingTtl = Math.max(
        1,
        Math.ceil((challenge.expiresAt.getTime() - Date.now()) / 1000),
      );
      await this.redis.set(key, JSON.stringify(challenge), remainingTtl);
      throw badRequest('OTP_INVALID', 'Invalid or expired OTP');
    }
    await this.redis.del(key);
    return challenge;
  }

  async hashPassword(password: string): Promise<string> {
    const fast = process.env.NODE_ENV === 'test' || process.env.OTP_FAST_HASH === '1';
    return argon2.hash(password, {
      type: argon2.argon2id,
      ...(fast ? { memoryCost: 2 ** 10, timeCost: 1, parallelism: 1 } : {}),
    });
  }

  async verifyPassword(hash: string, password: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, password);
    } catch {
      return false;
    }
  }

  /** Test helper: peek last OTP for an email (from mail queue payload). */
  peekLastOtpFromMail(email: string): string | undefined {
    const jobs = [...this.store.mailJobs].reverse();
    const hit = jobs.find(
      (j) =>
        j.to === email.toLowerCase() &&
        (j.type === 'OTP_REGISTER' ||
          j.type === 'OTP_EMAIL_CHANGE' ||
          j.type === 'OTP_PASSWORD_RESET'),
    );
    return hit?.payload?.code as string | undefined;
  }

  /** Deterministic token material helpers for session hashing */
  static hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  static randomToken(): string {
    return randomBytes(48).toString('base64url');
  }

  static newId(): string {
    return randomUUID();
  }
}

export { conflict };
