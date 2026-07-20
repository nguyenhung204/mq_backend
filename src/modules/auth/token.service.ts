import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'crypto';
import { RedisKeys } from '../../common/constants/redis-keys';
import { ErrorCode } from '../../common/errors/error-codes';
import { RedisService } from '../../infra/redis/redis.service';
import { User } from '../users/entities/user.entity';
import { UsersService } from '../users/users.service';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export interface AuthTokensWithUser extends AuthTokens {
  user: User;
}

interface AccessPayload {
  sub: string;
  email: string;
  roles: string[];
}

interface RefreshPayload {
  sub: string;
  jti: string;
  typ: 'refresh';
}

@Injectable()
export class TokenService {
  private readonly accessTtl: number;
  private readonly refreshTtl: number;
  private readonly accessSecret: string;
  private readonly refreshSecret: string;

  constructor(
    private readonly jwt: JwtService,
    private readonly redis: RedisService,
    private readonly usersService: UsersService,
    private readonly config: ConfigService,
  ) {
    this.accessTtl = this.config.getOrThrow<number>('jwt.accessTtlSeconds');
    this.refreshTtl = this.config.getOrThrow<number>('jwt.refreshTtlSeconds');
    this.accessSecret = this.config.getOrThrow<string>('jwt.accessSecret');
    this.refreshSecret = this.config.getOrThrow<string>('jwt.refreshSecret');
  }

  async issueTokens(user: User): Promise<AuthTokens> {
    const accessToken = await this.jwt.signAsync(
      {
        sub: user.id,
        email: user.email,
        roles: user.roles,
      } satisfies AccessPayload,
      {
        secret: this.accessSecret,
        expiresIn: this.accessTtl,
      },
    );

    const jti = randomUUID();
    const refreshToken = await this.jwt.signAsync(
      {
        sub: user.id,
        jti,
        typ: 'refresh',
      } satisfies RefreshPayload,
      {
        secret: this.refreshSecret,
        expiresIn: this.refreshTtl,
      },
    );

    await this.redis.set(
      RedisKeys.refreshToken(jti),
      user.id,
      this.refreshTtl,
    );
    await this.redis.sadd(RedisKeys.userRefreshSet(user.id), jti);
    await this.redis.expire(
      RedisKeys.userRefreshSet(user.id),
      this.refreshTtl,
    );

    return {
      accessToken,
      refreshToken,
      expiresIn: this.accessTtl,
    };
  }

  async rotateRefreshToken(refreshToken: string): Promise<AuthTokensWithUser> {
    let payload: RefreshPayload;
    try {
      payload = await this.jwt.verifyAsync<RefreshPayload>(refreshToken, {
        secret: this.refreshSecret,
      });
    } catch {
      throw new UnauthorizedException({
        error: {
          code: ErrorCode.UNAUTHORIZED,
          message: 'Invalid refresh token',
        },
      });
    }

    if (payload.typ !== 'refresh' || !payload.jti) {
      throw new UnauthorizedException({
        error: {
          code: ErrorCode.UNAUTHORIZED,
          message: 'Invalid refresh token',
        },
      });
    }

    const storedUserId = await this.redis.get(
      RedisKeys.refreshToken(payload.jti),
    );
    if (!storedUserId || storedUserId !== payload.sub) {
      throw new UnauthorizedException({
        error: {
          code: ErrorCode.UNAUTHORIZED,
          message: 'Refresh token has been revoked',
        },
      });
    }

    await this.revokeRefreshJti(payload.sub, payload.jti);

    const found = await this.findUserById(payload.sub);
    const tokens = await this.issueTokens(found);
    return { ...tokens, user: found };
  }

  async revokeRefreshJti(userId: string, jti: string): Promise<void> {
    await this.redis.del(RedisKeys.refreshToken(jti));
    await this.redis.srem(RedisKeys.userRefreshSet(userId), jti);
  }

  async revokeAllUserRefreshTokens(userId: string): Promise<void> {
    const jtis = await this.redis.smembers(RedisKeys.userRefreshSet(userId));
    const keys = jtis.map((jti) => RedisKeys.refreshToken(jti));
    await this.redis.del(...keys, RedisKeys.userRefreshSet(userId));
  }

  private async findUserById(userId: string): Promise<User> {
    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new UnauthorizedException({
        error: {
          code: ErrorCode.UNAUTHORIZED,
          message: 'User does not exist',
        },
      });
    }
    return user;
  }
}
