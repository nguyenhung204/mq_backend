import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { UnauthorizedAccessException } from '../../common/errors/domain.exceptions';
import { RedisService } from '../../infra/redis/redis.service';
import { User } from '../users/entities/user.entity';
import { UsersService } from '../users/users.service';
import { TokenService } from './token.service';

class FakeRedis {
  kv = new Map<string, string>();
  sets = new Map<string, Set<string>>();
  set = jest.fn(async (k: string, v: string) => void this.kv.set(k, v));
  get = jest.fn(async (k: string) => this.kv.get(k) ?? null);
  sadd = jest.fn(async (k: string, m: string) => {
    if (!this.sets.has(k)) this.sets.set(k, new Set());
    this.sets.get(k)!.add(m);
  });
  srem = jest.fn(
    async (k: string, m: string) => void this.sets.get(k)?.delete(m),
  );
  smembers = jest.fn(async (k: string) => [...(this.sets.get(k) ?? [])]);
  expire = jest.fn(async () => undefined);
  del = jest.fn(async (...keys: string[]) => {
    for (const k of keys) {
      this.kv.delete(k);
      this.sets.delete(k);
    }
  });
}

describe('TokenService', () => {
  const user = { id: 'u1', email: 'u@x.io' } as User;
  const cfg: Record<string, unknown> = {
    'jwt.accessTtlSeconds': 900,
    'jwt.refreshTtlSeconds': 3600,
    'jwt.accessSecret': 'a'.repeat(40),
    'jwt.refreshSecret': 'r'.repeat(40),
  };
  let redis: FakeRedis;
  let users: { findById: jest.Mock };
  let service: TokenService;
  const jwt = new JwtService({});

  beforeEach(() => {
    redis = new FakeRedis();
    users = { findById: jest.fn().mockResolvedValue(user) };
    service = new TokenService(
      jwt,
      redis as unknown as RedisService,
      users as unknown as UsersService,
      { getOrThrow: (k: string) => cfg[k] } as unknown as ConfigService,
    );
  });

  it('issueTokens stores the refresh jti in redis and returns expiresIn', async () => {
    const t = await service.issueTokens(user);
    expect(t.expiresIn).toBe(900);
    const p = jwt.decode(t.refreshToken) as {
      jti: string;
      sub: string;
      typ: string;
    };
    expect(p).toMatchObject({ sub: 'u1', typ: 'refresh' });
    expect(redis.kv.size).toBe(1);
    expect([...redis.kv.values()]).toEqual(['u1']);
  });

  it('rotateRefreshToken issues new tokens and revokes the old jti', async () => {
    const first = await service.issueTokens(user);
    const rotated = await service.rotateRefreshToken(first.refreshToken);
    expect(rotated.user).toBe(user);
    expect(rotated.refreshToken).not.toBe(first.refreshToken);
    // Old token cannot be reused (replay).
    await expect(
      service.rotateRefreshToken(first.refreshToken),
    ).rejects.toBeInstanceOf(UnauthorizedAccessException);
    // The new one still works.
    await expect(
      service.rotateRefreshToken(rotated.refreshToken),
    ).resolves.toBeDefined();
  });

  it('rejects garbage, wrong-secret and access tokens as refresh tokens', async () => {
    await expect(service.rotateRefreshToken('garbage')).rejects.toBeInstanceOf(
      UnauthorizedAccessException,
    );
    const forged = await jwt.signAsync(
      { sub: 'u1', jti: 'j', typ: 'refresh' },
      { secret: 'x'.repeat(40) },
    );
    await expect(service.rotateRefreshToken(forged)).rejects.toBeInstanceOf(
      UnauthorizedAccessException,
    );
    const { accessToken } = await service.issueTokens(user);
    await expect(
      service.rotateRefreshToken(accessToken),
    ).rejects.toBeInstanceOf(UnauthorizedAccessException);
  });

  it('rejects a refresh token whose stored owner differs from the subject', async () => {
    const t = await service.issueTokens(user);
    for (const k of redis.kv.keys()) redis.kv.set(k, 'someone-else');
    await expect(
      service.rotateRefreshToken(t.refreshToken),
    ).rejects.toBeInstanceOf(UnauthorizedAccessException);
  });

  it('keeps the old session usable when the user lookup fails', async () => {
    const t = await service.issueTokens(user);
    users.findById.mockResolvedValueOnce(null);
    await expect(
      service.rotateRefreshToken(t.refreshToken),
    ).rejects.toBeInstanceOf(UnauthorizedAccessException);
    users.findById.mockResolvedValue(user);
    await expect(
      service.rotateRefreshToken(t.refreshToken),
    ).resolves.toBeDefined();
  });

  it('revokeAllUserRefreshTokens removes every token of the user', async () => {
    const a = await service.issueTokens(user);
    const b = await service.issueTokens(user);
    await service.revokeAllUserRefreshTokens('u1');
    for (const t of [a, b]) {
      await expect(
        service.rotateRefreshToken(t.refreshToken),
      ).rejects.toBeInstanceOf(UnauthorizedAccessException);
    }
    expect(redis.kv.size).toBe(0);
  });

  it('rejects correctly-signed tokens with a wrong typ or a missing jti', async () => {
    const refreshSecret = cfg['jwt.refreshSecret'] as string;
    const wrongTyp = await jwt.signAsync(
      { sub: 'u1', jti: 'j', typ: 'access' },
      { secret: refreshSecret },
    );
    const noJti = await jwt.signAsync(
      { sub: 'u1', typ: 'refresh' },
      { secret: refreshSecret },
    );
    for (const token of [wrongTyp, noJti]) {
      await expect(service.rotateRefreshToken(token)).rejects.toBeInstanceOf(
        UnauthorizedAccessException,
      );
    }
  });

  it('stores refresh state with the configured TTL and tracks the jti per user', async () => {
    const t = await service.issueTokens(user);
    const { jti } = jwt.decode(t.refreshToken) as { jti: string };
    expect(redis.set).toHaveBeenCalledWith(
      expect.stringContaining(jti),
      'u1',
      3600,
    );
    expect(redis.expire).toHaveBeenCalledWith(expect.any(String), 3600);
    expect([...redis.sets.values()][0]).toEqual(new Set([jti]));
  });

  it('revoking removes the jti from the user set as well as the token key', async () => {
    const t = await service.issueTokens(user);
    const { jti } = jwt.decode(t.refreshToken) as { jti: string };
    await service.revokeRefreshJti('u1', jti);
    expect(redis.kv.size).toBe(0);
    expect(
      redis.sets.size === 0 ||
        [...redis.sets.values()].every((s) => s.size === 0),
    ).toBe(true);
  });

  it('revokeAllUserRefreshTokens also drops the per-user set', async () => {
    await service.issueTokens(user);
    await service.issueTokens(user);
    await service.revokeAllUserRefreshTokens('u1');
    expect(redis.sets.size).toBe(0);
  });
});
