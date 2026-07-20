import { Injectable } from '@nestjs/common';
import { MailQueueService } from '../../common/mail/mail.processor';
import { RedisClientService } from '../../common/redis/redis.module';
import {
  badRequest,
  conflict,
  forbidden,
  unauthorized,
} from '../../common/errors/http.exceptions';
import { AuditService } from '../users/audit.service';
import { AuthRepository } from './auth.repository';
import { OtpService } from './otp.service';
import { SessionService, TokenPair } from './session.service';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Injectable()
export class AuthService {
  constructor(
    private readonly repo: AuthRepository,
    private readonly otp: OtpService,
    private readonly sessions: SessionService,
    private readonly mail: MailQueueService,
    private readonly audit: AuditService,
    private readonly redis: RedisClientService,
  ) {}

  private normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }

  private assertEmail(email: string): void {
    if (!EMAIL_RE.test(email)) {
      throw badRequest('EMAIL_INVALID', 'Invalid email format');
    }
  }

  private assertPassword(password: string): void {
    if (!password || password.length < 8) {
      throw badRequest('PASSWORD_WEAK', 'Password must be at least 8 characters');
    }
  }

  async register(input: {
    email: string;
    password: string;
    fullName?: string;
    ref?: string;
    referrerId?: string;
  }): Promise<{ message: string }> {
    const email = this.normalizeEmail(input.email);
    this.assertEmail(email);
    this.assertPassword(input.password);

    if (await this.repo.resolveUserByEmail(email)) {
      throw conflict('EMAIL_IN_USE', 'Email already in use');
    }

    const referrerId = input.ref ?? input.referrerId ?? null;
    if (referrerId && !(await this.repo.resolveUserById(referrerId))) {
      throw badRequest('REFERRER_NOT_FOUND', 'Affiliate referrer not found');
    }

    const passwordHash = await this.otp.hashPassword(input.password);
    const { code } = await this.otp.createChallenge({
      purpose: 'REGISTER',
      email,
      payload: {
        passwordHash,
        fullName: input.fullName ?? null,
        referrerId,
      },
    });

    await this.mail.enqueue({
      type: 'OTP_REGISTER',
      to: email,
      payload: { code },
    });

    return { message: 'OTP sent' };
  }

  async resendRegistrationOtp(emailRaw: string): Promise<{ message: string }> {
    const email = this.normalizeEmail(emailRaw);
    this.assertEmail(email);
    if (await this.repo.resolveUserByEmail(email)) {
      throw conflict('EMAIL_IN_USE', 'Email already in use');
    }

    const raw = await this.redis.get(`otp:REGISTER:${email}`);
    if (!raw) {
      throw badRequest('OTP_INVALID', 'No pending registration OTP');
    }
    const challenge = JSON.parse(raw) as {
      payload: {
        passwordHash: string;
        fullName: string | null;
        referrerId?: string | null;
      };
    };
    const { code } = await this.otp.createChallenge({
      purpose: 'REGISTER',
      email,
      payload: challenge.payload,
    });
    await this.mail.enqueue({
      type: 'OTP_REGISTER',
      to: email,
      payload: { code },
    });
    return { message: 'OTP resent' };
  }

  async verifyRegistrationOtp(input: {
    email: string;
    code: string;
  }): Promise<TokenPair & { user: { id: string; email: string; status: string; roles: string[] } }> {
    const email = this.normalizeEmail(input.email);
    this.assertEmail(email);

    if (await this.repo.resolveUserByEmail(email)) {
      throw conflict('EMAIL_IN_USE', 'Email already in use');
    }

    const challenge = await this.otp.verify('REGISTER', email, input.code);
    const passwordHash = challenge.payload.passwordHash as string;
    if (!passwordHash) {
      throw badRequest('OTP_INVALID', 'Invalid or expired OTP');
    }

    const { user, roles } = await this.repo.createBuyerAccount({
      email,
      passwordHash,
      fullName: (challenge.payload.fullName as string | null) ?? null,
    });

    const referrerId = (challenge.payload.referrerId as string | null | undefined) ?? null;

    const tokens = await this.sessions.issueForUser(user, roles);

    await this.audit.append({
      action: 'USER_REGISTERED',
      actorId: null,
      targetUserId: user.id,
      outcome: 'SUCCESS',
      metadata: { email: user.email, roles, referrerId },
    });

    // Handlers (MLM affiliate attribution) subscribe via AuthRepository.subscribe
    this.repo.emit('user.registered', {
      userId: user.id,
      email: user.email,
      roles,
      referrerId,
    });

    return {
      ...tokens,
      user: {
        id: user.id,
        email: user.email,
        status: user.status,
        roles,
      },
    };
  }

  async signIn(input: {
    email: string;
    password: string;
  }): Promise<TokenPair & { user: { id: string; email: string; status: string; roles: string[] } }> {
    const email = this.normalizeEmail(input.email);
    const generic = () => unauthorized('INVALID_CREDENTIALS', 'Invalid email or password');

    const user = await this.repo.resolveUserByEmail(email);
    if (!user) throw generic();

    if (user.status === 'LOCKED') {
      throw forbidden('ACCOUNT_LOCKED', 'Account is locked');
    }
    if (user.status === 'DELETED') {
      throw forbidden('ACCOUNT_DELETED', 'Account has been deleted');
    }

    const cred = await this.repo.resolveCredential(user.id);
    if (!cred) throw generic();

    const ok = await this.otp.verifyPassword(cred.passwordHash, input.password);
    if (!ok) throw generic();

    const roles = this.sessions.rolesOf(user.id);
    const tokens = await this.sessions.issueForUser(user, roles);
    return {
      ...tokens,
      user: { id: user.id, email: user.email, status: user.status, roles },
    };
  }

  async refresh(refreshToken: string): Promise<TokenPair> {
    return this.sessions.rotateRefresh(refreshToken);
  }

  async signOut(refreshToken?: string): Promise<void> {
    if (refreshToken) await this.sessions.revokeRefresh(refreshToken);
  }

  /**
   * Forgot password step 1 — always returns generic success (no email enumeration).
   * OTP is only created/sent for ACTIVE accounts.
   */
  async requestPasswordResetOtp(emailRaw: string): Promise<{ message: string }> {
    const email = this.normalizeEmail(emailRaw);
    this.assertEmail(email);
    const message =
      'If an account exists for this email, a password reset code was sent';

    const user = await this.repo.resolveUserByEmail(email);
    if (!user || user.status !== 'ACTIVE') {
      return { message };
    }

    const { code } = await this.otp.createChallenge({
      purpose: 'PASSWORD_RESET',
      email,
      payload: { userId: user.id },
    });
    await this.mail.enqueue({
      type: 'OTP_PASSWORD_RESET',
      to: email,
      payload: { code },
    });
    return { message };
  }

  /** Forgot password step 2 — OTP + new password; invalidates sessions. */
  async resetPasswordWithOtp(input: {
    email: string;
    code: string;
    newPassword: string;
  }): Promise<{ message: string }> {
    const email = this.normalizeEmail(input.email);
    this.assertEmail(email);
    this.assertPassword(input.newPassword);

    const challenge = await this.otp.verify('PASSWORD_RESET', email, input.code);
    const user = await this.repo.resolveUserByEmail(email);
    if (!user || user.status !== 'ACTIVE') {
      throw badRequest('OTP_INVALID', 'Invalid or expired OTP');
    }
    if (challenge.payload?.userId && challenge.payload.userId !== user.id) {
      throw badRequest('OTP_INVALID', 'Invalid or expired OTP');
    }

    const hash = await this.otp.hashPassword(input.newPassword);
    this.repo.updatePassword(user.id, hash);
    this.repo.bumpSessionVersion(user.id);
    await this.sessions.revokeAllForUser(user.id);

    await this.audit.append({
      action: 'PASSWORD_CHANGED',
      actorId: user.id,
      targetUserId: user.id,
      outcome: 'SUCCESS',
      metadata: { via: 'forgot_password' },
    });

    return { message: 'Password updated' };
  }
}
