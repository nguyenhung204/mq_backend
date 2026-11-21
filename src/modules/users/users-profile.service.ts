import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { randomUUID } from 'crypto';
import {
  AvatarTooLargeException,
  EmailAlreadyInUseException,
  IncorrectPasswordException,
  InvalidAvatarException,
} from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { AttemptLimiterService } from '../../infra/redis/attempt-limiter.service';
import { MailService } from '../../infra/mail/mail.service';
import { StorageService } from '../../infra/storage/storage.service';
import { OtpService } from '../auth/otp.service';
import { PasswordService } from '../auth/password.service';
import { TokenService } from '../auth/token.service';
import { RegionsService } from '../regions/regions.service';
import { AvatarImageService } from './avatar-image.service';
import { AVATAR_MAX_BYTES } from './avatar.constants';
import { UsersService } from './users.service';

@Injectable()
export class UsersProfileService {
  constructor(
    private readonly usersService: UsersService,
    private readonly passwordService: PasswordService,
    private readonly otpService: OtpService,
    private readonly tokenService: TokenService,
    private readonly mailService: MailService,
    private readonly storageService: StorageService,
    private readonly avatarImageService: AvatarImageService,
    private readonly events: EventEmitter2,
    private readonly audit: AuditLogger,
    private readonly attempts: AttemptLimiterService,
    private readonly regions: RegionsService,
  ) {}

  async getProfile(userId: string) {
    const user = await this.usersService.findByIdOrFail(userId);
    return {
      message: 'Profile retrieved successfully',
      data: this.usersService.toOwnProfile(user),
    };
  }

  async updateProfile(userId: string, input: { fullName?: string }) {
    const user = await this.usersService.updateProfile(userId, input);
    this.audit.info({
      action: 'user.profile.update',
      outcome: 'success',
      actorId: userId,
      resourceType: 'user',
      resourceId: userId,
    });
    return {
      message: 'Profile updated successfully',
      data: this.usersService.toOwnProfile(user),
    };
  }

  /**
   * C3a: the user picks the region he is in. The region must exist and be enabled. Orders already placed never
   * change (orders.region_code is immutable). Every real change is audited with the old and the new value; asking
   * for the region the user already has changes nothing and writes no audit row.
   */
  async updateRegion(userId: string, regionCode: string) {
    const region = await this.regions.assertEnabled(regionCode);
    const change = await this.usersService.changeRegion(userId, region.code);
    if (change.changed) {
      this.audit.info({
        action: 'user.region.change',
        outcome: 'success',
        actorId: userId,
        resourceType: 'user',
        resourceId: userId,
        meta: { from: change.from, to: change.to },
      });
    }
    const user = await this.usersService.findByIdOrFail(userId);
    return {
      message: change.changed ? 'Region updated successfully' : 'Region unchanged',
      data: this.usersService.toOwnProfile(user),
    };
  }

  async updateAvatar(
    userId: string,
    file: Express.Multer.File | undefined,
  ) {
    if (!file?.buffer?.length) {
      throw new InvalidAvatarException('Avatar file is required');
    }
    if (file.size > AVATAR_MAX_BYTES) {
      throw new AvatarTooLargeException(AVATAR_MAX_BYTES);
    }

    const current = await this.usersService.findByIdOrFail(userId);
    const webpBuffer = await this.avatarImageService.toWebp(
      file.buffer,
      file.mimetype,
    );
    const key = `avatars/${userId}/${randomUUID()}.webp`;
    const avatarUrl = await this.storageService.uploadObject(
      key,
      webpBuffer,
      'image/webp',
    );

    const updated = await this.usersService.updateProfile(userId, {
      avatarUrl,
    });
    await this.storageService.deleteByPublicUrl(current.avatarUrl);

    this.audit.info({
      action: 'user.avatar.update',
      outcome: 'success',
      actorId: userId,
      resourceType: 'user',
      resourceId: userId,
      meta: { key },
    });

    return {
      message: 'Avatar updated successfully',
      data: this.usersService.toOwnProfile(updated),
    };
  }

  async requestEmailChange(userId: string, newEmail: string) {
    const normalized = newEmail.toLowerCase();
    const current = await this.usersService.findByIdOrFail(userId);
    if (current.email === normalized) {
      return {
        message: 'OTP has been sent to the new email',
        data: null,
      };
    }

    const exists = await this.usersService.existsByEmail(normalized);
    if (exists) {
      throw new EmailAlreadyInUseException();
    }

    const otp = this.otpService.generateCode();
    await this.otpService.saveEmailChangeOtp(userId, normalized, otp);
    await this.mailService.send({
      template: 'OTP_EMAIL_CHANGE',
      to: normalized,
      variables: {
        code: otp,
        ttlMinutes: String(this.otpService.getTtlMinutes()),
      },
    });

    this.audit.info({
      action: 'user.email.change_request',
      outcome: 'success',
      actorId: userId,
      meta: { newEmail: normalized },
    });

    return {
      message: 'OTP has been sent to the new email',
      data: null,
    };
  }

  async verifyEmailChange(userId: string, email: string, otp: string) {
    const current = await this.usersService.findByIdOrFail(userId);
    const newEmail = await this.otpService.verifyEmailChangeOtp(
      userId,
      email,
      otp,
    );

    const exists = await this.usersService.existsByEmail(newEmail);
    if (exists) {
      throw new EmailAlreadyInUseException();
    }

    const updated = await this.usersService.updateEmail(userId, newEmail);
    await this.otpService.clearEmailChangeOtp(userId);

    this.events.emit('user.email_changed', {
      userId,
      oldEmail: current.email,
      newEmail,
    });

    this.audit.info({
      action: 'user.email.changed',
      outcome: 'success',
      actorId: userId,
      resourceType: 'user',
      resourceId: userId,
      meta: { oldEmail: current.email, newEmail },
    });

    return {
      message: 'Email updated successfully',
      data: this.usersService.toOwnProfile(updated),
    };
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
  ) {
    const user = await this.usersService.findByIdOrFail(userId);
    // M-6: a stolen session must not be able to brute-force the current password.
    const attempt = await this.attempts.begin('change-password', userId);
    const ok = await this.passwordService.verify(
      user.passwordHash,
      currentPassword,
    );
    await this.attempts.finish('change-password', userId, ok, attempt, {
      actorId: userId,
    });
    if (!ok) {
      throw new IncorrectPasswordException();
    }

    const passwordHash = await this.passwordService.hash(newPassword);
    await this.usersService.updatePasswordHash(userId, passwordHash);
    await this.tokenService.revokeAllUserRefreshTokens(userId);

    this.audit.info({
      action: 'user.password.change',
      outcome: 'success',
      actorId: userId,
      resourceType: 'user',
      resourceId: userId,
    });

    return {
      message: 'Password changed successfully',
      data: null,
    };
  }
}
