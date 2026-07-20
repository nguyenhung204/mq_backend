import { Injectable, Optional } from '@nestjs/common';
import {
  CredentialRecord,
  MemoryStore,
  UserRecord,
  UserStatus,
} from '../../infra/memory/memory.store';
import { PrismaService } from '../../prisma/prisma.service';
import { OtpService } from './otp.service';
import { AuthPrismaStore } from './persistence/auth-prisma.store';

@Injectable()
export class AuthRepository {
  constructor(
    private readonly store: MemoryStore,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly prismaStore?: AuthPrismaStore,
  ) {}

  private usePrisma(): boolean {
    return this.prismaStore?.active() === true;
  }

  /** Memory-first; when prisma active, load + hydrate on miss. */
  private hydrateAuthBundle(bundle: {
    user: UserRecord;
    credential: CredentialRecord | null;
    roleCodes: string[];
  }): UserRecord {
    const { user, credential, roleCodes } = bundle;
    this.store.users.set(user.id, user);
    this.store.usersByEmail.set(user.email.trim().toLowerCase(), user.id);
    if (credential) this.store.credentials.set(user.id, credential);
    for (const code of roleCodes) {
      const roleId = this.store.rolesByCode.get(code);
      if (roleId) this.store.userRoles.add(`${user.id}:${roleId}`);
    }
    return user;
  }

  findUserByEmail(email: string): UserRecord | null {
    const id = this.store.usersByEmail.get(email.trim().toLowerCase());
    if (!id) return null;
    return this.store.users.get(id) ?? null;
  }

  findUserById(id: string): UserRecord | null {
    return this.store.users.get(id) ?? null;
  }

  findCredential(userId: string): CredentialRecord | null {
    return this.store.credentials.get(userId) ?? null;
  }

  async resolveUserByEmail(email: string): Promise<UserRecord | null> {
    const normalized = email.trim().toLowerCase();
    const cached = this.findUserByEmail(normalized);
    if (cached) return cached;
    if (!this.usePrisma()) return null;
    const bundle = await this.prismaStore!.loadAuthBundleByEmail(normalized);
    if (!bundle) return null;
    return this.hydrateAuthBundle(bundle);
  }

  async resolveUserById(id: string): Promise<UserRecord | null> {
    const cached = this.findUserById(id);
    if (cached) return cached;
    if (!this.usePrisma()) return null;
    const bundle = await this.prismaStore!.loadAuthBundleById(id);
    if (!bundle) return null;
    return this.hydrateAuthBundle(bundle);
  }

  async resolveCredential(userId: string): Promise<CredentialRecord | null> {
    const cached = this.findCredential(userId);
    if (cached) return cached;
    if (!this.usePrisma()) return null;
    const bundle = await this.prismaStore!.loadAuthBundleById(userId);
    if (!bundle) return null;
    this.hydrateAuthBundle(bundle);
    return bundle.credential;
  }

  async createBuyerAccount(input: {
    email: string;
    passwordHash: string;
    fullName?: string | null;
  }): Promise<{ user: UserRecord; roles: string[] }> {
    const email = input.email.trim().toLowerCase();
    if (this.store.usersByEmail.has(email)) {
      throw new Error('EMAIL_TAKEN');
    }
    const now = new Date();
    const user: UserRecord = {
      id: OtpService.newId(),
      email,
      fullName: input.fullName ?? null,
      avatarUrl: null,
      status: 'ACTIVE',
      sessionVersion: 0,
      phone: null,
      addressHouseDetail: null,
      anonymizedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    const credential: CredentialRecord = {
      id: OtpService.newId(),
      userId: user.id,
      passwordHash: input.passwordHash,
      updatedAt: now,
    };
    this.store.users.set(user.id, user);
    this.store.usersByEmail.set(email, user.id);
    this.store.credentials.set(user.id, credential);
    const buyerRoleId = this.store.rolesByCode.get('BUYER');
    if (!buyerRoleId) throw new Error('BUYER_ROLE_MISSING');
    this.store.userRoles.add(`${user.id}:${buyerRoleId}`);
    if (this.usePrisma()) {
      await this.prismaStore!.createBuyerAccount({ user, credential });
    }
    return { user, roles: ['BUYER'] };
  }

  async grantRole(userId: string, roleCode: string): Promise<void> {
    const roleId = this.store.rolesByCode.get(roleCode);
    if (!roleId) throw new Error(`ROLE_UNKNOWN:${roleCode}`);
    this.store.userRoles.add(`${userId}:${roleId}`);
    if (this.usePrisma()) {
      await this.prismaStore!.grantRole(userId, roleCode);
    }
  }

  updateUserStatus(userId: string, status: UserStatus, bumpSession: boolean): UserRecord {
    const user = this.store.users.get(userId);
    if (!user) throw new Error('USER_NOT_FOUND');
    user.status = status;
    if (bumpSession) user.sessionVersion += 1;
    user.updatedAt = new Date();
    if (this.usePrisma()) {
      void this.prismaStore!.upsertUser(user).catch(() => undefined);
    }
    return user;
  }

  /**
   * Soft-delete: status=DELETED, free email for re-register, bump session, revoke refresh.
   * Row + credentials retained for FK/audit integrity.
   */
  softDeleteUser(userId: string): { user: UserRecord; originalEmail: string } | null {
    const user = this.store.users.get(userId);
    if (!user) return null;
    if (user.status === 'DELETED') {
      return { user, originalEmail: user.email };
    }
    const originalEmail = user.email;
    this.store.usersByEmail.delete(originalEmail);
    const tombstoneEmail = `deleted.${userId}@deleted.local`;
    user.email = tombstoneEmail;
    user.status = 'DELETED';
    user.sessionVersion += 1;
    user.updatedAt = new Date();
    this.store.usersByEmail.set(tombstoneEmail, user.id);
    for (const [id, t] of [...this.store.refreshTokens]) {
      if (t.userId === userId && !t.revokedAt) {
        t.revokedAt = new Date();
      }
    }
    if (this.usePrisma()) {
      void this.prismaStore!.upsertUser(user).catch(() => undefined);
      void this.prismaStore!.revokeRefreshTokensForUser(userId).catch(() => undefined);
    }
    return { user, originalEmail };
  }

  /** @deprecated use softDeleteUser — kept for call-site rename period */
  deleteUserPhysical(userId: string): UserRecord | null {
    const result = this.softDeleteUser(userId);
    return result?.user ?? null;
  }

  updateProfile(
    userId: string,
    patch: Partial<Pick<UserRecord, 'fullName' | 'avatarUrl' | 'email'>>,
  ): UserRecord {
    const user = this.store.users.get(userId);
    if (!user) throw new Error('USER_NOT_FOUND');
    if (patch.email && patch.email !== user.email) {
      const next = patch.email.trim().toLowerCase();
      if (this.store.usersByEmail.has(next)) throw new Error('EMAIL_TAKEN');
      this.store.usersByEmail.delete(user.email);
      user.email = next;
      this.store.usersByEmail.set(next, user.id);
    }
    if (patch.fullName !== undefined) user.fullName = patch.fullName;
    if (patch.avatarUrl !== undefined) user.avatarUrl = patch.avatarUrl;
    user.updatedAt = new Date();
    if (this.usePrisma()) {
      void this.prismaStore!.upsertUser(user).catch(() => undefined);
    }
    return user;
  }

  updatePassword(userId: string, passwordHash: string): void {
    const cred = this.store.credentials.get(userId);
    if (!cred) throw new Error('CREDENTIAL_MISSING');
    cred.passwordHash = passwordHash;
    cred.updatedAt = new Date();
    if (this.usePrisma()) {
      void this.prismaStore!.upsertCredential(cred).catch(() => undefined);
    }
  }

  /** Invalidate JWT access tokens after password reset. */
  bumpSessionVersion(userId: string): UserRecord {
    const user = this.store.users.get(userId);
    if (!user) throw new Error('USER_NOT_FOUND');
    user.sessionVersion += 1;
    user.updatedAt = new Date();
    if (this.usePrisma()) {
      void this.prismaStore!.upsertUser(user).catch(() => undefined);
    }
    return user;
  }

  listUsers(page: number, pageSize: number): { items: UserRecord[]; total: number } {
    const all = [...this.store.users.values()]
      .filter((u) => u.status !== 'DELETED')
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const start = (page - 1) * pageSize;
    return { items: all.slice(start, start + pageSize), total: all.length };
  }

  private eventHandlers = new Map<string, Array<(payload: Record<string, unknown>) => void>>();

  subscribe(
    name: string,
    handler: (payload: Record<string, unknown>) => void,
  ): () => void {
    const list = this.eventHandlers.get(name) ?? [];
    list.push(handler);
    this.eventHandlers.set(name, list);
    return () => {
      const next = (this.eventHandlers.get(name) ?? []).filter((h) => h !== handler);
      this.eventHandlers.set(name, next);
    };
  }

  emit(name: string, payload: unknown): void {
    const record =
      payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>)
        : { value: payload };
    this.store.events.push({ name, payload });
    for (const handler of this.eventHandlers.get(name) ?? []) {
      handler(record);
    }
  }
}
