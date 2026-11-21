import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { Request } from 'express';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AUTH_COOKIE } from '../../../common/constants/auth-cookie';
import { UserRole } from '../../../common/constants/user-role';
import { UserStatus } from '../../../common/constants/user-status';
import {
  AccountLockedException,
  AccountPendingException,
  InvalidCredentialsException,
} from '../../../common/errors/domain.exceptions';
import { UsersService } from '../../users/users.service';

export interface JwtPayload {
  sub: string;
  email: string;
}

export interface AuthUser {
  id: string;
  email: string;
  roles: UserRole[];
  status: UserStatus;
  shopId?: string | null;
}

function extractAccessToken(request: Request): string | null {
  const cookieToken = request.cookies?.[AUTH_COOKIE.accessToken];
  if (typeof cookieToken === 'string' && cookieToken.length > 0) {
    return cookieToken;
  }
  return ExtractJwt.fromAuthHeaderAsBearerToken()(request);
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    config: ConfigService,
    private readonly usersService: UsersService,
  ) {
    super({
      jwtFromRequest: extractAccessToken,
      ignoreExpiration: false,
      secretOrKey: config.getOrThrow<string>('jwt.accessSecret'),
    });
  }

  async validate(payload: JwtPayload): Promise<AuthUser> {
    const user = await this.usersService.findById(payload.sub);
    if (!user || user.status === UserStatus.DELETED) {
      throw new InvalidCredentialsException();
    }
    if (user.status === UserStatus.LOCKED) {
      throw new AccountLockedException();
    }
    if (user.status === UserStatus.PENDING || user.status === UserStatus.PENDING_ACTIVATION) {
      throw new AccountPendingException();
    }
    return {
      id: user.id,
      email: user.email,
      roles: user.roles,
      status: user.status,
      shopId: user.shopId ?? null,
    };
  }
}
