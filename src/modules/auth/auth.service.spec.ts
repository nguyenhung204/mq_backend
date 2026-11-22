import { EventEmitter2 } from '@nestjs/event-emitter';
import { AuthService } from './auth.service';
import { OtpService } from './otp.service';
import { PasswordService } from './password.service';
import { TokenService } from './token.service';
import { UsersService } from '../users/users.service';
import { MailService } from '../../infra/mail/mail.service';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import {
  AccountLockedException,
  AccountPendingException,
  EmailAlreadyInUseException,
  InvalidCredentialsException,
} from '../../common/errors/domain.exceptions';

describe('AuthService', () => {
  const usersService = {
    existsBlockingRegistration: jest.fn(),
    createBuyer: jest.fn(),
    findByEmail: jest.fn(),
    findActiveByEmail: jest.fn(),
    findByReferralCode: jest.fn(),
    updatePasswordHash: jest.fn(),
    updatePasswordHashIfActive: jest.fn().mockResolvedValue(true),
    toProfile: jest.fn((user) => ({
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      avatarUrl: user.avatarUrl,
      status: user.status,
      roles: user.roles,
    })),
    toLoginProfile: jest.fn((user) => ({
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      avatarUrl: user.avatarUrl,
      status: user.status,
      roles: user.roles,
      shopId: user.shopId ?? null,
      hasWalletPin: Boolean(user.walletPinHash),
    })),
  };

  const passwordService = {
    hash: jest.fn(),
    verify: jest.fn(),
  };

  const otpService = {
    generateCode: jest.fn(),
    saveRegistrationOtp: jest.fn(),
    verifyRegistrationOtp: jest.fn(),
    clearRegistrationOtp: jest.fn(),
    getPendingRegistration: jest.fn(),
    getTtlMinutes: jest.fn(() => 10),
    savePasswordResetOtp: jest.fn(),
    verifyPasswordResetOtp: jest.fn(),
    clearPasswordResetOtp: jest.fn(),
    allowCodeRequest: jest.fn(async () => ({ allowed: true, firstThrottle: false })),
  };

  const tokenService = {
    issueTokens: jest.fn(),
    rotateRefreshToken: jest.fn(),
    revokeAllUserRefreshTokens: jest.fn(),
  };

  const mailService = {
    send: jest.fn(),
  };

  const events = {
    emit: jest.fn(),
  };

  const audit = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };

  const walletLedger = {
    ensureWallet: jest.fn().mockResolvedValue({ id: 'w1' }),
  };

  const mlmClosure = {
    syncOnRegister: jest.fn().mockResolvedValue(undefined),
  };

  const walletNotify = {
    toUser: jest.fn().mockResolvedValue(undefined),
  };

  const regions = {
    assertEnabled: jest.fn(async (code: unknown) => {
      const c = String(code).toUpperCase();
      if (!['TW', 'VN', 'MY', 'SG'].includes(c)) throw new Error('REGION_INVALID');
      return { code: c };
    }),
  };

  const subAccountsCore = { assertInviteUsable: jest.fn(), createFromInvite: jest.fn(), findPendingByEmail: jest.fn().mockResolvedValue(null) };

  let service: AuthService;

  beforeEach(() => {
    otpService.allowCodeRequest.mockResolvedValue({ allowed: true, firstThrottle: false });
    jest.clearAllMocks();
    service = new AuthService(
      usersService as unknown as UsersService,
      passwordService as unknown as PasswordService,
      otpService as unknown as OtpService,
      tokenService as unknown as TokenService,
      mailService as unknown as MailService,
      events as unknown as EventEmitter2,
      audit as unknown as AuditLogger,
      walletLedger as never,
      mlmClosure as never,
      walletNotify as never,
      regions as never,
      subAccountsCore as never,
    );
  });

  describe('Flow 01 registration', () => {
    it('startRegistration sends OTP when email is free', async () => {
      usersService.existsBlockingRegistration.mockResolvedValue(false);
      otpService.generateCode.mockReturnValue('123456');

      const result = await service.startRegistration(
        'Buyer@Example.com',
      );

      expect(result.message).toContain('OTP');
      expect(result.data).toBeNull();
      expect(passwordService.hash).not.toHaveBeenCalled();
      expect(mailService.send).toHaveBeenCalled();
    });

    it('startRegistration rejects duplicate email', async () => {
      usersService.existsBlockingRegistration.mockResolvedValue(true);
      await expect(
        service.startRegistration('buyer@example.com'),
      ).rejects.toBeInstanceOf(EmailAlreadyInUseException);
    });

    it('verifyRegistrationOtp verifies OTP first, hashes password, creates BUYER and returns tokens separately', async () => {
      const user = {
        id: 'user-1',
        email: 'buyer@example.com',
        fullName: null,
        avatarUrl: null,
        status: UserStatus.ACTIVE,
        roles: [UserRole.BUYER],
      };
      otpService.verifyRegistrationOtp.mockResolvedValue({
        fullName: 'Alice Buyer',
        referrerCode: null,
      });
      passwordService.hash.mockResolvedValue('hashed-password');
      usersService.createBuyer.mockResolvedValue({
        ...user,
        fullName: 'Alice Buyer',
        referralCode: 'ABCD1234',
      });
      usersService.findByReferralCode.mockResolvedValue(null);
      tokenService.issueTokens.mockResolvedValue({
        accessToken: 'access',
        refreshToken: 'refresh',
        expiresIn: 900,
      });

      const result = await service.verifyRegistrationOtp(
        'buyer@example.com',
        '123456',
        'Password1',
      );

      expect(passwordService.hash).toHaveBeenCalledWith('Password1');
      expect(usersService.createBuyer).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'buyer@example.com',
          passwordHash: 'hashed-password',
          roles: [UserRole.BUYER],
          fullName: 'Alice Buyer',
          referrerId: null,
        }),
      );
      expect(walletLedger.ensureWallet).toHaveBeenCalled();
      expect(mlmClosure.syncOnRegister).toHaveBeenCalled();
      expect(result.tokens.accessToken).toBe('access');
      expect(result.data.user.id).toBe('user-1');
      expect(result.message).toContain('Registration');
      expect(events.emit).toHaveBeenCalledWith(
        'user.registered',
        expect.any(Object),
      );
    });

    it('verifyRegistrationOtp does not hash password if OTP verification fails', async () => {
      otpService.verifyRegistrationOtp.mockRejectedValue(new Error('INVALID_OTP'));

      await expect(
        service.verifyRegistrationOtp('buyer@example.com', '000000', 'Password1'),
      ).rejects.toThrow('INVALID_OTP');

      expect(passwordService.hash).not.toHaveBeenCalled();
      expect(usersService.createBuyer).not.toHaveBeenCalled();
    });
  });

  describe('login', () => {
    it('returns tokens for valid credentials', async () => {
      const user = {
        id: 'user-1',
        email: 'buyer@example.com',
        passwordHash: 'hash',
        status: UserStatus.ACTIVE,
        roles: [UserRole.BUYER],
        fullName: null,
        avatarUrl: null,
      };
      usersService.findByEmail.mockResolvedValue(user);
      passwordService.verify.mockResolvedValue(true);
      tokenService.issueTokens.mockResolvedValue({
        accessToken: 'a',
        refreshToken: 'r',
        expiresIn: 900,
      });

      const result = await service.login('buyer@example.com', 'Password1');
      expect(result.tokens.accessToken).toBe('a');
      expect(result.data.user.email).toBe('buyer@example.com');
    });

    it('rejects locked account with 403', async () => {
      usersService.findByEmail.mockResolvedValue({
        id: 'user-1',
        email: 'buyer@example.com',
        passwordHash: 'hash',
        status: UserStatus.LOCKED,
        roles: [UserRole.BUYER],
      });

      await expect(
        service.login('buyer@example.com', 'Password1'),
      ).rejects.toBeInstanceOf(AccountLockedException);
    });

    it('rejects pending account with 403', async () => {
      usersService.findByEmail.mockResolvedValue({
        id: 'user-1',
        email: 'admin@example.com',
        passwordHash: 'hash',
        status: UserStatus.PENDING,
        roles: [UserRole.ADMIN],
        pendingRoles: [UserRole.ADMIN],
      });

      await expect(
        service.login('admin@example.com', 'Password1'),
      ).rejects.toBeInstanceOf(AccountPendingException);
    });

    it('rejects bad password with 401', async () => {
      usersService.findByEmail.mockResolvedValue({
        id: 'user-1',
        email: 'buyer@example.com',
        passwordHash: 'hash',
        status: UserStatus.ACTIVE,
        roles: [UserRole.BUYER],
      });
      passwordService.verify.mockResolvedValue(false);

      await expect(
        service.login('buyer@example.com', 'wrong'),
      ).rejects.toBeInstanceOf(InvalidCredentialsException);
    });
  });

  describe('forgot password', () => {
    it('returns generic success even when email missing', async () => {
      usersService.findActiveByEmail.mockResolvedValue(null);
      const result = await service.requestPasswordResetOtp('nope@example.com');
      expect(result.message).toBeTruthy();
      expect(mailService.send).not.toHaveBeenCalled();
    });

    it('resets password and revokes sessions', async () => {
      usersService.findActiveByEmail.mockResolvedValue({
        id: 'user-1',
        email: 'buyer@example.com',
        status: UserStatus.ACTIVE,
      });
      otpService.verifyPasswordResetOtp.mockResolvedValue(undefined);
      passwordService.hash.mockResolvedValue('new-hash');

      const result = await service.resetPassword(
        'buyer@example.com',
        '123456',
        'NewPass12',
      );

      expect(usersService.updatePasswordHashIfActive).toHaveBeenCalledWith(
        'user-1',
        'new-hash',
      );
      expect(tokenService.revokeAllUserRefreshTokens).toHaveBeenCalledWith(
        'user-1',
      );
      expect(result.message).toBeTruthy();
    });
  });

  describe('code request cap (N3-01, N8, R29, R32)', () => {
    const over = { allowed: false, firstThrottle: true };

    it('forgot-password over the cap: generic answer, no code/mail, audit throttled=true once', async () => {
      usersService.findActiveByEmail.mockResolvedValue({ id: 'u1', email: 'a@b.c' });
      otpService.allowCodeRequest.mockResolvedValue(over);
      const r = await service.requestPasswordResetOtp('A@B.c');
      expect(r.message).toBe('If the email exists, an OTP has been sent');
      expect(otpService.savePasswordResetOtp).not.toHaveBeenCalled();
      expect(mailService.send).not.toHaveBeenCalled();
      expect(otpService.allowCodeRequest).toHaveBeenCalledWith('password-reset', 'a@b.c');
      expect(audit.info).toHaveBeenCalledWith(
        expect.objectContaining({ meta: { otpSent: false, throttled: true } }),
      );
      expect(audit.warn).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'user.otp_request.throttled', meta: expect.objectContaining({ throttled: true }) }),
      );
    });

    it('repeat denials in the same window are not audited again (dedupe)', async () => {
      usersService.findActiveByEmail.mockResolvedValue({ id: 'u1', email: 'a@b.c' });
      otpService.allowCodeRequest.mockResolvedValue({ allowed: false, firstThrottle: false });
      audit.warn.mockClear();
      await service.requestPasswordResetOtp('a@b.c');
      expect(audit.warn).not.toHaveBeenCalled();
    });

    it('unknown email never touches the cap', async () => {
      usersService.findActiveByEmail.mockResolvedValue(null);
      const r = await service.requestPasswordResetOtp('x@y.z');
      expect(r.message).toBe('If the email exists, an OTP has been sent');
      expect(otpService.allowCodeRequest).not.toHaveBeenCalled();
    });

    it('N8: registration start over the cap sends nothing and writes NOTHING (the pending record belongs to the mailed code)', async () => {
      usersService.existsBlockingRegistration.mockResolvedValue(false);
      otpService.allowCodeRequest.mockResolvedValue(over);
      const r = await service.startRegistration('new@x.io', 'Name');
      expect(r.message).toBe('OTP has been sent to your email');
      expect(otpService.saveRegistrationOtp).not.toHaveBeenCalled();
      expect(mailService.send).not.toHaveBeenCalled();
    });

    it('R29: resend uses the registration kind; over the cap sends nothing', async () => {
      otpService.getPendingRegistration.mockResolvedValue({ fullName: null, referrerCode: null });
      otpService.allowCodeRequest.mockResolvedValue(over);
      const r = await service.resendRegistrationOtp('New@x.io');
      expect(r.message).toBe('OTP has been resent');
      expect(otpService.allowCodeRequest).toHaveBeenCalledWith('registration', 'new@x.io');
      expect(otpService.saveRegistrationOtp).not.toHaveBeenCalled();
    });
  });
});
