import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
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

    // C4: an unclaimed sub-account does not block this e-mail: the registration (after OTP proof) claims or replaces it
    const exists = await this.usersService.existsBlockingRegistration(normalizedEmail);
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

    const passwordHash = await this.passwordService.hash(password);
    const cap = await this.otpService.allowCodeRequest('registration', normalizedEmail);
    if (!cap.allowed) {
      // Over the cap: no new code and NO write. The pending record belongs to the code that was already mailed: rewriting its
      // password hash / referral code here would let whoever re-submits for an address (the cap is per e-mail, an attacker can
      // exhaust it first) choose the password the mailbox holder's code creates the account with.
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

    // C4: an owner may have reserved this e-mail as an unclaimed sub-account. An ordinary registration NEVER becomes that
    // sub-account (the person proved the mailbox, not that they accept a stranger's tree): the reservation is discarded, in the
    // same transaction as the new account, and the person registers as a normal account. Becoming the sub-account takes the
    // claim mail (it names the owner) or an invite link.
    const reserved = await this.subAccounts.findPendingByEmail(normalizedEmail);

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

    const create = async (m?: EntityManager) => {
      let created: Awaited<ReturnType<typeof this.usersService.createBuyer>>;
      const input = {
        email: normalizedEmail,
        passwordHash: pending.passwordHash,
        roles: [UserRole.BUYER],
        fullName: pending.fullName,
        referrerId,
        referralCode,
        regionCode,
      };
      try {
        created = m ? await this.usersService.createBuyer(input, m) : await this.usersService.createBuyer(input);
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

      if (referrerId && referrerId === created.id) {
        throw new ReferrerInvalidException('Cannot refer yourself');
      }

      if (m) {
        await this.walletLedger.ensureWallet(created.id, m);
        await this.mlmClosure.syncOnRegister(created.id, referrerId, m);
      } else {
        await this.walletLedger.ensureWallet(created.id);
        await this.mlmClosure.syncOnRegister(created.id, referrerId);
      }
      return created;
    };
    const user = reserved
      ? await this.subAccounts.createDiscardingReservation(normalizedEmail, create)
      : await create();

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
    if (user.status === UserStatus.PENDING_ACTIVATION) {
      // an unclaimed sub-account has nobody's password: the same answer as a wrong one
      throw new InvalidCredentialsException();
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
    if (result.user.status === UserStatus.PENDING || result.user.status === UserStatus.PENDING_ACTIVATION) {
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
    await this.sendResetOtp(email);
    return {
      message: 'If the email exists, an OTP has been sent',
      data: null,
    };
  }

  /**
   * The code of the forgot-password flow. Returns whether a code was REALLY mailed (false: no such account, or the per-email
   * hourly cap swallowed it): the public answer stays generic, the sub-account creation reports it as `setupMailSent`.
   * An unclaimed sub-account (C4) gets the claim mail, which names the owner who set it up.
   */
  async sendResetOtp(email: string): Promise<boolean> {
    const normalizedEmail = email.toLowerCase();
    // C4: an unclaimed sub-account asks for its claim code through the same flow (the code proves the mailbox)
    const user = await this.findResettable(normalizedEmail);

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
      await this.otpService.savePasswordResetOtp(normalizedEmail, otp, user.id);
      const variables = {
        code: otp,
        ttlMinutes: String(this.otpService.getTtlMinutes()),
      };
      if (user.status === UserStatus.PENDING_ACTIVATION) {
        await this.mailService.send({
          template: 'SUB_ACCOUNT_CLAIM',
          to: normalizedEmail,
          variables: {
            ...variables,
            ownerName: user.parentAccountId ? await this.subAccounts.ownerLabel(user.parentAccountId) : 'Someone',
          },
        });
      } else {
        await this.mailService.send({ template: 'OTP_PASSWORD_RESET', to: normalizedEmail, variables });
      }
    }

    this.audit.info({
      action: 'auth.forgot_password.request',
      outcome: 'success',
      actorEmail: normalizedEmail,
      meta: { otpSent: Boolean(user) && allowed, throttled: !allowed },
    });
    return Boolean(user) && allowed;
  }

  async resetPassword(email: string, code: string, newPassword: string) {
    const normalizedEmail = email.toLowerCase();
    const user = await this.findResettable(normalizedEmail);
    if (!user) {
      throw new InvalidOtpException();
    }

    // the code must have been issued for THIS account (a stale claim code does not work on the account that replaced the reservation)
    await this.otpService.verifyPasswordResetOtp(normalizedEmail, code, user.id);
    const passwordHash = await this.passwordService.hash(newPassword);
    if (user.status === UserStatus.PENDING_ACTIVATION) {
      // C4: the mailbox holder claims the sub-account an owner reserved for this e-mail, choosing a password
      const claimed = await this.subAccounts.claimPending(user.id, passwordHash);
      if (!claimed) throw new InvalidOtpException(); // expired, declined or deleted meanwhile
      await this.otpService.clearPasswordResetOtp(normalizedEmail);
      if (user.parentAccountId) {
        await this.walletNotify.toUser(
          user.parentAccountId,
          'Sub-account confirmed',
          `${claimed.fullName ?? claimed.email} confirmed the sub-account you created.`,
          NotificationType.REFERRAL_DOWNLINE_JOINED,
          { downlineUserId: claimed.id },
        );
      }
      return { message: 'Password has been updated', data: null };
    }
    // status check and write in one conditional UPDATE: a row that stopped being ACTIVE meanwhile is never written
    if (!(await this.usersService.updatePasswordHashIfActive(user.id, passwordHash))) throw new InvalidOtpException();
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

  /** An ACTIVE account, or an unclaimed sub-account (C4), by e-mail. */
  private async findResettable(normalizedEmail: string): Promise<User | null> {
    const active = await this.usersService.findActiveByEmail(normalizedEmail);
    if (active) return active;
    const reserved = await this.subAccounts.findPendingByEmail(normalizedEmail);
    return reserved ? this.usersService.findById(reserved.id) : null;
  }

  /**
   * C4: the person at the e-mail refuses the sub-account an owner reserved for it. Proof is the emailed code (the same
   * code the claim uses); the reservation is discarded (e-mail freed, owner's slot returned). Always the same answer.
   */
  async declineSubAccount(email: string, code: string) {
    const normalizedEmail = email.toLowerCase();
    const reserved = await this.subAccounts.findPendingByEmail(normalizedEmail);
    if (!reserved) throw new InvalidOtpException();
    await this.otpService.verifyPasswordResetOtp(normalizedEmail, code, reserved.id);
    await this.otpService.clearPasswordResetOtp(normalizedEmail);
    const done = await this.subAccounts.discardPending(reserved.id, 'DECLINED');
    if (!done) throw new InvalidOtpException();
    return { message: 'The sub-account was declined', data: null };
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
