import { Injectable, NotFoundException } from '@nestjs/common';
import { MailQueueService } from '../../common/mail/mail.processor';
import {
  badRequest,
  conflict,
  unauthorized,
} from '../../common/errors/http.exceptions';
import { StorageService } from '../../common/storage/storage.service';
import { OtpService } from '../auth/otp.service';
import { SessionService } from '../auth/session.service';
import { AuditService } from './audit.service';
import { UsersRepository } from './users.repository';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Injectable()
export class UsersService {
  constructor(
    private readonly repo: UsersRepository,
    private readonly sessions: SessionService,
    private readonly otp: OtpService,
    private readonly mail: MailQueueService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
  ) {}

  getMe(userId: string) {
    const user = this.repo.findById(userId);
    if (!user) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      avatarUrl: user.avatarUrl,
      status: user.status,
      roles: this.sessions.rolesOf(user.id),
    };
  }

  /** Resolve user from Prisma on cold start (shop notify after approve). */
  async getMeResolved(userId: string) {
    const user = await this.repo.resolveById(userId);
    if (!user) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      avatarUrl: user.avatarUrl,
      status: user.status,
      roles: this.sessions.rolesOf(user.id),
    };
  }

  async updateProfile(
    userId: string,
    patch: { fullName?: string; avatarUrl?: string },
  ) {
    const user = this.repo.updateProfile(userId, patch);
    await this.audit.append({
      action: 'PROFILE_UPDATED',
      actorId: userId,
      targetUserId: userId,
      outcome: 'SUCCESS',
      metadata: { fields: Object.keys(patch) },
    });
    return this.getMe(user.id);
  }

  async uploadAvatar(
    userId: string,
    file: { mime: string; buffer: Buffer },
  ) {
    const existing = this.repo.findById(userId);
    if (!existing) {
      throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    }
    const previousUrl = existing.avatarUrl;
    const uploaded = await this.storage.uploadAvatar({
      ownerId: userId,
      mime: file.mime,
      buffer: file.buffer,
    });
    const me = await this.updateProfile(userId, { avatarUrl: uploaded.url });
    if (previousUrl && previousUrl !== uploaded.url) {
      await this.storage.deleteObject(previousUrl, { ownerId: userId });
    }
    return me;
  }

  async requestEmailChangeOtp(userId: string, newEmailRaw: string) {
    const newEmail = newEmailRaw.trim().toLowerCase();
    if (!EMAIL_RE.test(newEmail)) {
      throw badRequest('EMAIL_INVALID', 'Invalid email format');
    }
    const existing = this.repo.findByEmail(newEmail);
    if (existing && existing.id !== userId) {
      throw conflict('EMAIL_IN_USE', 'Email already in use');
    }
    const { code } = await this.otp.createChallenge({
      purpose: 'EMAIL_CHANGE',
      email: newEmail,
      payload: { userId, newEmail },
    });
    await this.mail.enqueue({
      type: 'OTP_EMAIL_CHANGE',
      to: newEmail,
      payload: { code },
    });
    return { message: 'OTP sent' };
  }

  async verifyEmailChangeOtp(userId: string, newEmailRaw: string, code: string) {
    const newEmail = newEmailRaw.trim().toLowerCase();
    const challenge = await this.otp.verify('EMAIL_CHANGE', newEmail, code);
    if (challenge.payload.userId !== userId) {
      throw badRequest('OTP_INVALID', 'Invalid or expired OTP');
    }
    const existing = this.repo.findByEmail(newEmail);
    if (existing && existing.id !== userId) {
      throw conflict('EMAIL_IN_USE', 'Email already in use');
    }
    this.repo.updateProfile(userId, { email: newEmail });
    await this.audit.append({
      action: 'EMAIL_CHANGED',
      actorId: userId,
      targetUserId: userId,
      outcome: 'SUCCESS',
      metadata: { newEmail },
    });
    return this.getMe(userId);
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
  ) {
    if (!newPassword || newPassword.length < 8) {
      throw badRequest('PASSWORD_WEAK', 'Password must be at least 8 characters');
    }
    const cred = this.repo.getCredential(userId);
    if (!cred) throw unauthorized('UNAUTHORIZED', 'Unauthorized');
    const ok = await this.otp.verifyPassword(cred.passwordHash, currentPassword);
    if (!ok) {
      throw unauthorized('INVALID_PASSWORD', 'Current password is incorrect');
    }
    const hash = await this.otp.hashPassword(newPassword);
    this.repo.updatePassword(userId, hash);
    await this.audit.append({
      action: 'PASSWORD_CHANGED',
      actorId: userId,
      targetUserId: userId,
      outcome: 'SUCCESS',
    });
    return { message: 'Password updated' };
  }

  listUsers(page = 1, pageSize = 20) {
    const { items, total } = this.repo.list(page, pageSize);
    return {
      items: items.map((u) => ({
        id: u.id,
        email: u.email,
        fullName: u.fullName,
        status: u.status,
        createdAt: u.createdAt,
      })),
      page,
      pageSize,
      total,
    };
  }

  async lockUser(actorId: string, userId: string) {
    const target = this.repo.findById(userId);
    if (!target) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    if (target.status === 'DELETED') {
      throw conflict('ACCOUNT_DELETED', 'Cannot lock a soft-deleted account');
    }
    const locked = this.repo.lock(userId);
    await this.sessions.revokeAllForUser(userId);
    await this.mail.enqueue({
      type: 'ACCOUNT_LOCKED',
      to: locked.email,
      payload: { userId },
    });
    await this.audit.append({
      action: 'USER_LOCKED',
      actorId,
      targetUserId: userId,
      outcome: 'SUCCESS',
      metadata: { priorStatus: target.status, newStatus: 'LOCKED' },
    });
    this.repo.emit('user.locked', { userId, actorId });
    return { id: locked.id, status: locked.status, sessionVersion: locked.sessionVersion };
  }

  async unlockUser(actorId: string, userId: string) {
    const target = this.repo.findById(userId);
    if (!target) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    if (target.status === 'DELETED') {
      throw conflict('ACCOUNT_DELETED', 'Cannot unlock a soft-deleted account');
    }
    const unlocked = this.repo.unlock(userId);
    await this.mail.enqueue({
      type: 'ACCOUNT_UNLOCKED',
      to: unlocked.email,
      payload: { userId },
    });
    await this.audit.append({
      action: 'USER_UNLOCKED',
      actorId,
      targetUserId: userId,
      outcome: 'SUCCESS',
      metadata: { priorStatus: target.status, newStatus: 'ACTIVE' },
    });
    this.repo.emit('user.unlocked', { userId, actorId });
    return { id: unlocked.id, status: unlocked.status };
  }

  async deleteUser(actorId: string, userId: string) {
    const target = this.repo.findById(userId);
    if (!target) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    if (target.status === 'DELETED') {
      return { deleted: true, soft: true };
    }
    await this.sessions.revokeAllForUser(userId);
    const result = this.repo.softDelete(userId);
    if (!result) {
      throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    }
    const { originalEmail } = result;
    await this.audit.append({
      action: 'USER_DELETED',
      actorId,
      targetUserId: userId,
      outcome: 'SUCCESS',
      metadata: { email: originalEmail, soft: true },
    });
    await this.mail.enqueue({
      type: 'ACCOUNT_DELETED',
      to: originalEmail,
      payload: { userId },
    });
    this.repo.emit('user.deleted', { userId, actorId, email: originalEmail, soft: true });
    return { deleted: true, soft: true };
  }

  /** Idempotent role grant used by shop approve (SELLER). */
  async grantRole(userId: string, roleCode: string): Promise<{ roles: string[] }> {
    const user = await this.repo.resolveById(userId);
    if (!user) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    try {
      await this.repo.grantRole(userId, roleCode);
    } catch (e) {
      if (String((e as Error).message).startsWith('ROLE_UNKNOWN')) {
        throw badRequest('ROLE_UNKNOWN', `Unknown role ${roleCode}`);
      }
      throw e;
    }
    return { roles: this.sessions.rolesOf(userId) };
  }
}
