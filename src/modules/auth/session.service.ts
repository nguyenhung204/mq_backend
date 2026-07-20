import { Injectable, Optional } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { MemoryStore, CredentialRecord, RefreshTokenRecord, UserRecord } from '../../infra/memory/memory.store';
import { unauthorized } from '../../common/errors/http.exceptions';
import { RedisClientService } from '../../common/redis/redis.module';
import { OtpService } from './otp.service';
import { AuthPrismaStore } from './persistence/auth-prisma.store';

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  tokenType: 'Bearer';
}

export interface AccessPayload {
  sub: string;
  email: string;
  roles: string[];
  permissions: string[];
  sessionVersion: number;
  typ: 'access';
}

const ACCESS_TTL = Number(process.env.JWT_ACCESS_TTL_SECONDS ?? 900);
const REFRESH_TTL = Number(process.env.JWT_REFRESH_TTL_SECONDS ?? 604800);
const ACCESS_SECRET = process.env.JWT_ACCESS_SECRET ?? 'dev-access-secret-change-me-32chars';
const REFRESH_SECRET = process.env.JWT_REFRESH_SECRET ?? 'dev-refresh-secret-change-me-32chars';

function b64url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function sign(payload: object, secret: string, ttlSeconds: number): string {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(
    JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds }),
  );
  const data = `${header}.${body}`;
  const sig = createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyJwt<T extends object>(token: string, secret: string): T {
  const parts = token.split('.');
  if (parts.length !== 3) throw unauthorized('TOKEN_INVALID', 'Invalid token');
  const [header, body, sig] = parts;
  const data = `${header}.${body}`;
  const expected = createHmac('sha256', secret).update(data).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw unauthorized('TOKEN_INVALID', 'Invalid token');
  }
  const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T & {
    exp: number;
  };
  if (payload.exp < Math.floor(Date.now() / 1000)) {
    throw unauthorized('TOKEN_EXPIRED', 'Token expired');
  }
  return payload;
}

/** Role → permission map (seeded RBAC). */
export const ROLE_PERMISSIONS: Record<string, string[]> = {
  BUYER: [
    'users:self',
    'shops:apply',
    'products:listing',
    'order:checkout',
    'order:cancel',
    'order:rma:create',
    'finance:report:view',
    'wallet:pin:setup',
    'wallet:p2p:transfer',
    'wallet:withdraw:request',
    'mlm:affiliate:read',
    'mlm:network:read',
    'mlm:leaderboard:read',
    'commission:me:read',
  ],
  SELLER: [
    'users:self',
    'shops:apply',
    'products:seller',
    'products:listing',
    'inventory:slip:create',
    'inventory:slip:approve',
    'inventory:stocks:view',
    'inventory:transfer',
    'order:cancel',
    'order:shipping:update',
    'marketing:promo:manage',
    'VIEW_MKT_MAT',
    'finance:report:view',
    'wallet:pin:setup',
    'wallet:p2p:transfer',
    'wallet:withdraw:request',
    'mlm:affiliate:read',
    'mlm:network:read',
    'mlm:leaderboard:read',
    'commission:me:read',
  ],
  ADMIN: [
    'users:self',
    'users:list',
    'users:lock',
    'users:unlock',
    'users:delete',
    'shops:approve',
    'shops:reject',
    'shops:violation',
    'products:admin',
    'products:listing',
    'inventory:slip:admin',
    'order:cancel',
    'order:rma:decide',
    'marketing:promo:manage',
    'marketing:promo:approve',
    'marketing:banner:publish',
    'VIEW_MKT_MAT',
    'finance:payout:create',
    'finance:payout:approve',
    'finance:report:view',
    'staff.manage',
    'audit.read',
    'wallet:withdraw:approve',
    'mlm:affiliate:read',
    'mlm:network:read',
    'commission:me:read',
    'commission:admin:close',
    'commission:admin:ranks',
    'inventory:stocks:view',
    'inventory:transfer',
    'catalog:banned:manage',
    'wallet:adjust',
    'mlm:leaderboard:read',
  ],
  SUPER_ADMIN: [
    'users:self',
    'users:list',
    'users:lock',
    'users:unlock',
    'users:delete',
    'shops:approve',
    'shops:reject',
    'shops:violation',
    'products:admin',
    'products:listing',
    'inventory:slip:admin',
    'order:cancel',
    'order:rma:decide',
    'marketing:promo:manage',
    'marketing:promo:approve',
    'marketing:banner:publish',
    'VIEW_MKT_MAT',
    'finance:payout:create',
    'finance:payout:approve',
    'finance:config:submit',
    'finance:report:view',
    'staff.manage',
    'staff.approve',
    'audit.read',
    'backup.start',
    'pii.anonymize.execute',
    'platform.super',
    'wallet:withdraw:approve',
    'mlm:affiliate:read',
    'mlm:network:read',
    'commission:me:read',
    'commission:admin:close',
    'commission:admin:ranks',
    'inventory:stocks:view',
    'inventory:transfer',
    'catalog:banned:manage',
    'wallet:adjust',
    'mlm:leaderboard:read',
  ],
  ACCOUNTING: [
    'users:self',
    'order:rma:decide',
    'finance:payout:create',
    'finance:config:apply',
    'finance:report:view',
    'audit.read',
    'wallet:withdraw:approve',
    'commission:admin:close',
    'mlm:leaderboard:read',
    'mlm:network:read',
  ],
  /** Excel NV KHO */
  WAREHOUSE_STAFF: [
    'users:self',
    'products:listing',
    'products:seller',
    'inventory:slip:create',
    'inventory:slip:approve',
    'inventory:slip:admin',
    'inventory:stocks:view',
    'inventory:transfer',
    'order:shipping:update',
  ],
  /** Excel NV CSKH */
  CS_STAFF: [
    'users:self',
    'products:listing',
    'products:seller',
    'order:cancel',
    'order:shipping:update',
    'order:rma:decide',
    'order:rma:create',
    'VIEW_MKT_MAT',
    'finance:report:view',
  ],
};

@Injectable()
export class SessionService {
  constructor(
    private readonly store: MemoryStore,
    private readonly redis: RedisClientService,
    @Optional() private readonly prismaStore?: AuthPrismaStore,
  ) {}

  private usePrisma(): boolean {
    return this.prismaStore?.active() === true;
  }

  private refreshHashKey(tokenHash: string): string {
    return `auth:refresh:h:${tokenHash}`;
  }

  private refreshUserKey(userId: string): string {
    return `auth:refresh:u:${userId}`;
  }

  private async persistRefresh(row: RefreshTokenRecord): Promise<void> {
    const ttlSec = Math.max(1, Math.ceil((row.expiresAt.getTime() - Date.now()) / 1000));
    await this.redis.kvSet(
      this.refreshHashKey(row.tokenHash),
      JSON.stringify({
        id: row.id,
        userId: row.userId,
        tokenHash: row.tokenHash,
        expiresAt: row.expiresAt.toISOString(),
        createdAt: row.createdAt.toISOString(),
      }),
      ttlSec,
    );
    await this.redis.setAdd(this.refreshUserKey(row.userId), row.tokenHash);
  }

  private async loadRefreshByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    const raw = await this.redis.kvGet(this.refreshHashKey(tokenHash));
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as {
        id: string;
        userId: string;
        tokenHash: string;
        expiresAt: string;
        createdAt: string;
      };
      return {
        id: parsed.id,
        userId: parsed.userId,
        tokenHash: parsed.tokenHash,
        expiresAt: new Date(parsed.expiresAt),
        revokedAt: null,
        createdAt: new Date(parsed.createdAt),
      };
    } catch {
      return null;
    }
  }

  private async dropRefresh(tokenHash: string, userId?: string): Promise<void> {
    await this.redis.del(this.refreshHashKey(tokenHash));
    if (userId) {
      await this.redis.setRemove(this.refreshUserKey(userId), tokenHash);
    }
  }

  private hydrateAuthBundle(bundle: {
    user: UserRecord;
    credential: CredentialRecord | null;
    roleCodes: string[];
  }): void {
    const { user, credential, roleCodes } = bundle;
    this.store.users.set(user.id, user);
    this.store.usersByEmail.set(user.email.trim().toLowerCase(), user.id);
    if (credential) this.store.credentials.set(user.id, credential);
    for (const code of roleCodes) {
      const roleId = this.store.rolesByCode.get(code);
      if (roleId) this.store.userRoles.add(`${user.id}:${roleId}`);
    }
  }

  private permissionsFor(roles: string[]): string[] {
    const set = new Set<string>();
    for (const r of roles) {
      for (const p of ROLE_PERMISSIONS[r] ?? []) set.add(p);
    }
    return [...set];
  }

  async issueForUser(user: UserRecord, roles: string[]): Promise<TokenPair> {
    const permissions = this.permissionsFor(roles);
    const accessToken = sign(
      {
        sub: user.id,
        email: user.email,
        roles,
        permissions,
        sessionVersion: user.sessionVersion,
        typ: 'access',
      } satisfies AccessPayload,
      ACCESS_SECRET,
      ACCESS_TTL,
    );
    const refreshRaw = OtpService.randomToken();
    const refreshToken = sign(
      { sub: user.id, jti: OtpService.newId(), typ: 'refresh', raw: refreshRaw },
      REFRESH_SECRET,
      REFRESH_TTL,
    );
    const row: RefreshTokenRecord = {
      id: OtpService.newId(),
      userId: user.id,
      tokenHash: OtpService.hashToken(refreshToken),
      expiresAt: new Date(Date.now() + REFRESH_TTL * 1000),
      revokedAt: null,
      createdAt: new Date(),
    };
    await this.persistRefresh(row);
    return {
      accessToken,
      refreshToken,
      expiresIn: ACCESS_TTL,
      tokenType: 'Bearer',
    };
  }

  async verifyAccess(token: string): Promise<AccessPayload> {
    const payload = verifyJwt<AccessPayload>(token, ACCESS_SECRET);
    if (payload.typ !== 'access') {
      throw unauthorized('TOKEN_INVALID', 'Invalid token');
    }
    let user = this.store.users.get(payload.sub);
    if (!user && this.usePrisma()) {
      const bundle = await this.prismaStore!.loadAuthBundleById(payload.sub);
      if (bundle) {
        this.hydrateAuthBundle(bundle);
        user = bundle.user;
      }
    }
    if (!user) throw unauthorized('UNAUTHORIZED', 'Unauthorized');
    if (user.status === 'LOCKED') {
      throw unauthorized('ACCOUNT_LOCKED', 'Account is locked');
    }
    if (user.status === 'DELETED') {
      throw unauthorized('ACCOUNT_DELETED', 'Account has been deleted');
    }
    if (user.sessionVersion !== payload.sessionVersion) {
      throw unauthorized('SESSION_REVOKED', 'Session revoked');
    }
    return payload;
  }

  async rotateRefresh(refreshToken: string): Promise<TokenPair> {
    const payload = verifyJwt<{ sub: string; typ: string }>(refreshToken, REFRESH_SECRET);
    if (payload.typ !== 'refresh') {
      throw unauthorized('TOKEN_INVALID', 'Invalid token');
    }
    const hash = OtpService.hashToken(refreshToken);
    const existing = await this.loadRefreshByHash(hash);
    if (!existing || existing.expiresAt.getTime() < Date.now()) {
      throw unauthorized('TOKEN_INVALID', 'Invalid token');
    }
    await this.dropRefresh(hash, existing.userId);
    let user = this.store.users.get(payload.sub);
    if (!user && this.usePrisma()) {
      const bundle = await this.prismaStore!.loadAuthBundleById(payload.sub);
      if (bundle) {
        this.hydrateAuthBundle(bundle);
        user = bundle.user;
      }
    }
    if (!user || user.status === 'DELETED') {
      throw unauthorized('UNAUTHORIZED', 'Unauthorized');
    }
    if (user.status !== 'ACTIVE') {
      throw unauthorized('UNAUTHORIZED', 'Unauthorized');
    }
    const roles = this.rolesOf(user.id);
    return this.issueForUser(user, roles);
  }

  async revokeRefresh(refreshToken: string): Promise<void> {
    const hash = OtpService.hashToken(refreshToken);
    const existing = await this.loadRefreshByHash(hash);
    await this.dropRefresh(hash, existing?.userId);
  }

  async revokeAllForUser(userId: string): Promise<void> {
    const key = this.refreshUserKey(userId);
    const hashes = await this.redis.setMembers(key);
    for (const hash of hashes) {
      await this.redis.del(this.refreshHashKey(hash));
    }
    await this.redis.setDelete(key);
  }

  rolesOf(userId: string): string[] {
    const roles: string[] = [];
    for (const key of this.store.userRoles) {
      if (!key.startsWith(`${userId}:`)) continue;
      const roleId = key.split(':')[1];
      const role = this.store.roles.get(roleId);
      if (role) roles.push(role.code);
    }
    return roles;
  }

  permissionsOf(userId: string): string[] {
    return this.permissionsFor(this.rolesOf(userId));
  }
}
