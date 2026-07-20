import { Injectable } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  AuditLogRecord,
  CredentialRecord,
  RefreshTokenRecord,
  UserRecord,
  UserStatus,
} from '../../../infra/memory/memory.store';
import { usePrismaPersistence } from '../../../infra/persistence/use-prisma';
import { PrismaService } from '../../../prisma/prisma.service';

@Injectable()
export class AuthPrismaStore {
  constructor(private readonly prisma: PrismaService) {}

  active(): boolean {
    return usePrismaPersistence(this.prisma);
  }

  private client(): PrismaClient {
    const c = this.prisma.clientOrNull;
    if (!c) throw new Error('PRISMA_NOT_CONNECTED');
    return c;
  }

  async ensureRoles(): Promise<void> {
    const defs = [
      { code: 'BUYER', name: 'Buyer' },
      { code: 'SELLER', name: 'Seller' },
      { code: 'ADMIN', name: 'Admin' },
      { code: 'SUPER_ADMIN', name: 'Super Admin' },
      { code: 'ACCOUNTING', name: 'Accounting' },
      { code: 'WAREHOUSE_STAFF', name: 'Warehouse Staff (NV Kho)' },
      { code: 'CS_STAFF', name: 'CS Staff (NV CSKH)' },
    ];
    for (const d of defs) {
      await this.client().role.upsert({
        where: { code: d.code },
        create: d,
        update: { name: d.name },
      });
    }
  }

  async upsertUser(user: UserRecord): Promise<void> {
    const db = this.client();
    await db.user.upsert({
      where: { id: user.id },
      create: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        avatarUrl: user.avatarUrl,
        status: user.status,
        sessionVersion: user.sessionVersion,
        phone: user.phone,
        addressHouseDetail: user.addressHouseDetail,
        anonymizedAt: user.anonymizedAt,
        createdAt: user.createdAt,
      },
      update: {
        email: user.email,
        fullName: user.fullName,
        avatarUrl: user.avatarUrl,
        status: user.status,
        sessionVersion: user.sessionVersion,
        phone: user.phone,
        addressHouseDetail: user.addressHouseDetail,
        anonymizedAt: user.anonymizedAt,
      },
    });
  }

  async upsertCredential(cred: CredentialRecord): Promise<void> {
    const db = this.client();
    await db.credential.upsert({
      where: { userId: cred.userId },
      create: {
        id: cred.id,
        userId: cred.userId,
        passwordHash: cred.passwordHash,
        updatedAt: cred.updatedAt,
      },
      update: {
        passwordHash: cred.passwordHash,
        updatedAt: cred.updatedAt,
      },
    });
  }

  async grantRole(userId: string, roleCode: string): Promise<void> {
    await this.ensureRoles();
    const db = this.client();
    const role = await db.role.findUnique({ where: { code: roleCode } });
    if (!role) throw new Error(`ROLE_MISSING:${roleCode}`);
    await db.userRole.upsert({
      where: { userId_roleId: { userId, roleId: role.id } },
      create: { userId, roleId: role.id },
      update: {},
    });
  }

  async createBuyerAccount(input: {
    user: UserRecord;
    credential: CredentialRecord;
  }): Promise<void> {
    await this.upsertUser(input.user);
    await this.upsertCredential(input.credential);
    await this.grantRole(input.user.id, 'BUYER');
  }

  async updateUserStatus(userId: string, status: UserStatus, sessionVersion: number): Promise<void> {
    await this.client().user.update({
      where: { id: userId },
      data: { status, sessionVersion },
    });
  }

  async upsertRefreshToken(token: RefreshTokenRecord): Promise<void> {
    const db = this.client();
    await db.refreshToken.upsert({
      where: { id: token.id },
      create: {
        id: token.id,
        userId: token.userId,
        tokenHash: token.tokenHash,
        expiresAt: token.expiresAt,
        revokedAt: token.revokedAt,
        createdAt: token.createdAt,
      },
      update: {
        tokenHash: token.tokenHash,
        expiresAt: token.expiresAt,
        revokedAt: token.revokedAt,
      },
    });
  }

  async revokeRefreshToken(tokenHash: string): Promise<void> {
    const db = this.client();
    const now = new Date();
    await db.refreshToken.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: now },
    });
  }

  async revokeRefreshTokensForUser(userId: string): Promise<void> {
    const db = this.client();
    const now = new Date();
    await db.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now },
    });
  }

  async appendAuditLog(row: AuditLogRecord): Promise<void> {
    const db = this.client();
    await db.auditLog.create({
      data: {
        id: row.id,
        action: row.action,
        actorId: row.actorId,
        targetUserId: row.targetUserId,
        outcome: row.outcome,
        metadata: (row.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
        ipAddress: row.ipAddress ?? undefined,
        createdAt: row.createdAt,
      },
    });
  }

  private mapUser(row: {
    id: string;
    email: string;
    fullName: string | null;
    avatarUrl: string | null;
    status: string;
    sessionVersion: number;
    phone: string | null;
    addressHouseDetail: string | null;
    anonymizedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }): UserRecord {
    return {
      id: row.id,
      email: row.email,
      fullName: row.fullName,
      avatarUrl: row.avatarUrl,
      status: row.status as UserStatus,
      sessionVersion: row.sessionVersion,
      phone: row.phone,
      addressHouseDetail: row.addressHouseDetail,
      anonymizedAt: row.anonymizedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  /** Load user + credential + role codes for memory hydrate (sign-in / JWT). */
  async loadAuthBundleByEmail(email: string): Promise<{
    user: UserRecord;
    credential: CredentialRecord | null;
    roleCodes: string[];
  } | null> {
    const db = this.client();
    const row = await db.user.findUnique({
      where: { email: email.trim().toLowerCase() },
      include: {
        credential: true,
        roles: { include: { role: true } },
      },
    });
    if (!row) return null;
    return {
      user: this.mapUser(row),
      credential: row.credential
        ? {
            id: row.credential.id,
            userId: row.credential.userId,
            passwordHash: row.credential.passwordHash,
            updatedAt: row.credential.updatedAt,
          }
        : null,
      roleCodes: row.roles.map((r) => r.role.code),
    };
  }

  async loadAuthBundleById(userId: string): Promise<{
    user: UserRecord;
    credential: CredentialRecord | null;
    roleCodes: string[];
  } | null> {
    const db = this.client();
    const row = await db.user.findUnique({
      where: { id: userId },
      include: {
        credential: true,
        roles: { include: { role: true } },
      },
    });
    if (!row) return null;
    return {
      user: this.mapUser(row),
      credential: row.credential
        ? {
            id: row.credential.id,
            userId: row.credential.userId,
            passwordHash: row.credential.passwordHash,
            updatedAt: row.credential.updatedAt,
          }
        : null,
      roleCodes: row.roles.map((r) => r.role.code),
    };
  }

  async findActiveRefreshByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    const row = await this.client().refreshToken.findFirst({
      where: { tokenHash, revokedAt: null },
    });
    if (!row) return null;
    return {
      id: row.id,
      userId: row.userId,
      tokenHash: row.tokenHash,
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
      createdAt: row.createdAt,
    };
  }
}
