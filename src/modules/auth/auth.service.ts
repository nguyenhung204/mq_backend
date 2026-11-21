import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { randomBytes } from 'crypto';
import { NotificationType } from '../../common/constants/notification-type';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { REFERRAL_CODE_LENGTH } from '../../common/constants/wallet.constants';
import {
  AccountLockedException,
  AccountPendingException,
  EmailAlreadyInUseException,
  InvalidCredentialsException,
  InvalidOtpException,
  ReferrerInvalidException,
  ReferrerNotFoundException,
} from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MailService } from '../../infra/mail/mail.service';
import { MlmClosureService } from '../mlm/mlm-closure.service';
import { User } from '../users/entities/user.entity';
import { UsersService } from '../users/users.service';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { RegionsService } from '../regions/regions.service';
import {
  hashInviteToken,
  SubAccountsCoreService,
} from '../sub-accounts/sub-accounts-core.service';
import { WalletNotifyService } from '../wallet/wallet-notify.service';
import { OtpService } from './otp.service';
import { PasswordService } from './password.service';
import { AuthTokens, TokenService } from './token.service';

export interface AuthSessionResult {
  message: string;
  data: {
    user: ReturnType<UsersService['toLoginProfile']>;
  };
  tokens: AuthTokens;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly usersService: UsersService,
    private readonly passwordService: PasswordService,
    private readonly otpService: OtpService,
    private readonly tokenService: TokenService,
    private readonly mailService: MailService,
    private readonly events: EventEmitter2,
    private readonly audit: AuditLogger,
    private readonly walletLedger: WalletLedgerService,
    private readonly mlmClosure: MlmClosureService,
    private readonly walletNotify: WalletNotifyService,
    private readonly regions: RegionsService,
    private readonly subAccounts: SubAccountsCoreService,
  ) {}

  /** Throttled OTP requests are audited once per window (deduped by the caller). */
  private auditThrottled(action: string, email: string, first: boolean): void {
    if (!first) return;
    this.audit.warn({
      action: 'user.otp_request.throttled',
      outcome: 'denied',
      actorEmail: email,
      resourceType: 'user',
      reason: 'otp_request_cap',
      meta: { flow: action, throttled: true },
    });
  }

  async startRegistration(
    email: string,
    password: string,
    fullName?: string,
    referrerCode?: string,
    regionCode?: string,
    inviteToken?: string,
  ) {
    const normalizedEmail = email.toLowerCase();
    // C3a: a region that is unknown or switched off is refused before anything is stored or sent
    const region =
      regionCode === undefined
        ? null
        : (await this.regions.assertEnabled(regionCode)).code;
    const exists = await this.usersService.existsByEmail(normalizedEmail);
    if (exists) {
      this.audit.warn({
        action: 'auth.register.start',
        outcome: 'failure',
        actorEmail: normalizedEmail,
        resourceType: 'user',
        reason: 'Email already in use',
      });
      throw new EmailAlreadyInUseException();
    }

    if (referrerCode?.trim()) {
      const referrer = await this.usersService.findByReferralCode(
        referrerCode.trim(),
      );
      if (!referrer || referrer.status === UserStatus.DELETED) {
        throw new ReferrerNotFoundException();
      }
    }

    // C4: an invite token makes the new account a sub-account of the inviting owner. Checked now (not used): the token is
    // consumed at verify, in the creation transaction. The owner IS the referrer, so a referral code cannot be mixed in.
    let inviteTokenHash: string | undefined;
    if (inviteToken?.trim()) {
      if (referrerCode?.trim()) {
        throw new ReferrerInvalidException('inviteToken and referrerCode cannot be combined');
      }
      inviteTokenHash = hashInviteToken(inviteToken.trim());
      await this.subAccounts.assertInviteUsable(inviteTokenHash);
    }

    const passwordHash = await this.passwordService.hash(password);
    const cap = await this.otpService.allowCodeRequest('registration', normalizedEmail);
    if (!cap.allowed) {
      // Over the cap: no new code, but keep the latest submitted data against
      // the code already sent so verify never completes with a stale hash.
      await this.otpService.updatePendingRegistrationData(
        normalizedEmail,
        passwordHash,
        fullName,
        referrerCode,
        region,
        inviteTokenHash,
      );
      this.auditThrottled('auth.register.start', normalizedEmail, cap.firstThrottle);
      return { message: 'OTP has been sent to your email', data: null };
    }
    const otp = this.otpService.generateCode();
    await this.otpService.saveRegistrationOtp(
      normalizedEmail,
      passwordHash,
      otp,
      fullName,
      referrerCode,
      region,
      inviteTokenHash,
    );

    await this.mailService.send({
      template: 'OTP_REGISTER',
      to: normalizedEmail,
      variables: {
        code: otp,
        ttlMinutes: String(this.otpService.getTtlMinutes()),
      },
    });

    this.audit.info({
      action: 'auth.register.start',
      outcome: 'success',
      actorEmail: normalizedEmail,
      resourceType: 'registration',
      meta: {
        otpTtlMinutes: this.otpService.getTtlMinutes(),
        regionCode: region,
        ...(inviteTokenHash ? { subAccountInvite: true } : {}),
      },
    });

    return {
      message: 'OTP has been sent to your email',
      data: null,
    };
  }

  async verifyRegistrationOtp(
    email: string,
    otp: string,
  ): Promise<AuthSessionResult> {
    const normalizedEmail = email.toLowerCase();
    const pending = await this.otpService.verifyRegistrationOtp(
      normalizedEmail,
      otp,
    );

    if (pending.inviteTokenHash) {
      return this.completeInviteRegistration(normalizedEmail, pending);
    }

    let referrerId: string | null = null;
    if (pending.referrerCode) {
      const referrer = await this.usersService.findByReferralCode(
        pending.referrerCode,
      );
      if (!referrer || referrer.status !== UserStatus.ACTIVE) {
        throw new ReferrerNotFoundException();
      }
      referrerId = referrer.id;
    }

    // C3a: the region may have been switched off since the registration started: refuse (the user starts again)
    const regionCode =
      pending.regionCode == null
        ? undefined
        : (await this.regions.assertEnabled(pending.regionCode)).code;

    const referralCode = await this.generateUniqueReferralCode();

    let user: Awaited<ReturnType<typeof this.usersService.createBuyer>>;
    try {
      user = await this.usersService.createBuyer({
        email: normalizedEmail,
        passwordHash: pending.passwordHash,
        roles: [UserRole.BUYER],
        fullName: pending.fullName,
        referrerId,
        referralCode,
        regionCode,
      });
    } catch (err: unknown) {
      // Handle race condition: email taken between startRegistration and verifyOtp
      if (
        err instanceof Error &&
        'code' in err &&
        (err as { code: string }).code === '23505'
      ) {
        throw new EmailAlreadyInUseException();
      }
      throw err;
    }

    if (referrerId && referrerId === user.id) {
      throw new ReferrerInvalidException('Cannot refer yourself');
    }

    await this.walletLedger.ensureWallet(user.id);
    await this.mlmClosure.syncOnRegister(user.id, referrerId);

    if (referrerId) {
      await this.walletNotify.toUser(
        referrerId,
        'New downline joined',
        `${user.fullName ?? user.email} registered with your referral link.`,
        NotificationType.REFERRAL_DOWNLINE_JOINED,
        { downlineUserId: user.id },
      );
    }

    await this.otpService.clearRegistrationOtp(normalizedEmail);
    return this.buildSessionResult(
      user,
      'Registration successful',
      'auth.register.complete',
    );
  }

  /**
   * C4: registration started with a sub-account invite. One transaction (SubAccountsCoreService): the token is consumed by a
   * conditional UPDATE, the owner's counter is claimed, the user, closure rows and wallet are written. Any failure (cap,
   * duplicate email, token used meanwhile) rolls everything back, the invite stays usable, and the pending OTP is kept.
   */
  private async completeInviteRegistration(
    normalizedEmail: string,
    pending: {
      passwordHash: string;
      fullName: string | null;
      regionCode: string | null;
      inviteTokenHash: string | null;
    },
  ): Promise<AuthSessionResult> {
    const created = await this.subAccounts.createFromInvite(pending.inviteTokenHash!, {
      email: normalizedEmail,
      passwordHash: pending.passwordHash,
      fullName: pending.fullName,
      regionCode: pending.regionCode ?? undefined,
    });
    await this.walletNotify.toUser(
      created.parentId,
      'New sub-account joined',
      `${created.user.fullName ?? created.user.email} joined your account through your invite link.`,
      NotificationType.REFERRAL_DOWNLINE_JOINED,
      { downlineUserId: created.user.id },
    );
    await this.otpService.clearRegistrationOtp(normalizedEmail);
    return this.buildSessionResult(
      created.user,
      'Registration successful',
      'auth.register.complete',
    );
  }

  private async generateUniqueReferralCode(): Promise<string> {
    for (let i = 0; i < 10; i++) {
      const code = randomBytes(Math.ceil(REFERRAL_CODE_LENGTH / 2))
        .toString('hex')
        .slice(0, REFERRAL_CODE_LENGTH)
        .toUpperCase();
      const existing = await this.usersService.findByReferralCode(code);
      if (!existing) return code;
    }
    throw new ReferrerInvalidException('Failed to allocate referral code');
  }

  async resendRegistrationOtp(email: string) {
    const normalizedEmail = email.toLowerCase();
    const pending =
      await this.otpService.getPendingRegistration(normalizedEmail);
    const cap = await this.otpService.allowCodeRequest('registration', normalizedEmail);
    if (!cap.allowed) {
      this.auditThrottled('auth.register.resend_otp', normalizedEmail, cap.firstThrottle);
      return { message: 'OTP has been resent', data: null };
    }
    const otp = this.otpService.generateCode();
    await this.otpService.saveRegistrationOtp(
      normalizedEmail,
      pending.passwordHash,
      otp,
      pending.fullName,
      pending.referrerCode,
      pending.regionCode,
      pending.inviteTokenHash,
    );

    await this.mailService.send({
      template: 'OTP_REGISTER',
      to: normalizedEmail,
      variables: {
        code: otp,
        ttlMinutes: String(this.otpService.getTtlMinutes()),
      },
    });

    this.audit.info({
      action: 'auth.register.resend_otp',
      outcome: 'success',
      actorEmail: normalizedEmail,
      resourceType: 'registration',
    });

    return {
      message: 'OTP has been resent',
      data: null,
    };
  }

  async login(email: string, password: string): Promise<AuthSessionResult> {
    const normalizedEmail = email.toLowerCase();
    const user = await this.usersService.findByEmail(normalizedEmail);

    if (!user || user.status === UserStatus.DELETED) {
      throw new InvalidCredentialsException();
    }
    if (user.status === UserStatus.LOCKED) {
      this.audit.warn({
        action: 'auth.login',
        outcome: 'denied',
        actorEmail: normalizedEmail,
        resourceId: user.id,
        reason: 'Account locked',
      });
      throw new AccountLockedException();
    }
    if (user.status === UserStatus.PENDING) {
      this.audit.warn({
        action: 'auth.login',
        outcome: 'denied',
        actorEmail: normalizedEmail,
        resourceId: user.id,
        reason: 'Account pending approval',
      });
      throw new AccountPendingException();
    }

    const ok = await this.passwordService.verify(user.passwordHash, password);
    if (!ok) {
      throw new InvalidCredentialsException();
    }

    return this.buildSessionResult(user, 'Login successful', 'auth.login');
  }

  async refresh(refreshToken: string): Promise<AuthSessionResult> {
    const result = await this.tokenService.rotateRefreshToken(refreshToken);

    if (result.user.status === UserStatus.LOCKED) {
      await this.tokenService.revokeAllUserRefreshTokens(result.user.id);
      throw new AccountLockedException();
    }
    if (result.user.status === UserStatus.PENDING) {
      await this.tokenService.revokeAllUserRefreshTokens(result.user.id);
      throw new AccountPendingException();
    }

    this.audit.info({
      action: 'auth.refresh',
      outcome: 'success',
      actorId: result.user.id,
      actorEmail: result.user.email,
      resourceType: 'session',
    });

    return {
      message: 'Session refreshed successfully',
      data: { user: this.usersService.toLoginProfile(result.user) },
      tokens: {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        expiresIn: result.expiresIn,
      },
    };
  }

  async logout(userId: string): Promise<{ message: string; data: null }> {
    await this.tokenService.revokeAllUserRefreshTokens(userId);
    this.audit.info({
      action: 'auth.logout',
      outcome: 'success',
      actorId: userId,
      resourceType: 'session',
    });
    return {
      message: 'Logout successful',
      data: null,
    };
  }

  async requestPasswordResetOtp(email: string) {
    const normalizedEmail = email.toLowerCase();
    const user = await this.usersService.findActiveByEmail(normalizedEmail);

    // Over the per-email hourly cap: same generic response, no new code.
    const cap = user
      ? await this.otpService.allowCodeRequest('password-reset', normalizedEmail)
      : { allowed: true, firstThrottle: false };
    const allowed = cap.allowed;
    if (!allowed) {
      this.auditThrottled('auth.forgot_password.request', normalizedEmail, cap.firstThrottle);
    }
    if (user && allowed) {
      const otp = this.otpService.generateCode();
      await this.otpService.savePasswordResetOtp(normalizedEmail, otp);
      await this.mailService.send({
        template: 'OTP_PASSWORD_RESET',
        to: normalizedEmail,
        variables: {
          code: otp,
          ttlMinutes: String(this.otpService.getTtlMinutes()),
        },
      });
    }

    this.audit.info({
      action: 'auth.forgot_password.request',
      outcome: 'success',
      actorEmail: normalizedEmail,
      meta: { otpSent: Boolean(user) && allowed, throttled: !allowed },
    });

    return {
      message: 'If the email exists, an OTP has been sent',
      data: null,
    };
  }

  async resetPassword(email: string, code: string, newPassword: string) {
    const normalizedEmail = email.toLowerCase();
    const user = await this.usersService.findActiveByEmail(normalizedEmail);
    if (!user) {
      throw new InvalidOtpException();
    }

    await this.otpService.verifyPasswordResetOtp(normalizedEmail, code);
    const passwordHash = await this.passwordService.hash(newPassword);
    await this.usersService.updatePasswordHash(user.id, passwordHash);
    await this.otpService.clearPasswordResetOtp(normalizedEmail);
    await this.tokenService.revokeAllUserRefreshTokens(user.id);

    this.audit.info({
      action: 'auth.forgot_password.reset',
      outcome: 'success',
      actorId: user.id,
      actorEmail: user.email,
      resourceType: 'user',
      resourceId: user.id,
    });

    return {
      message: 'Password has been updated',
      data: null,
    };
  }

  private async buildSessionResult(
    user: User,
    message: string,
    action: string,
  ): Promise<AuthSessionResult> {
    const tokens = await this.tokenService.issueTokens(user);

    if (action === 'auth.register.complete') {
      this.events.emit('user.registered', {
        userId: user.id,
        email: user.email,
        registeredAt: new Date().toISOString(),
      });
    }

    this.audit.info({
      action,
      outcome: 'success',
      actorId: user.id,
      actorEmail: user.email,
      resourceType: 'user',
      resourceId: user.id,
      meta: { roles: user.roles },
    });

    return {
      message,
      data: { user: this.usersService.toLoginProfile(user) },
      tokens,
    };
  }
}
