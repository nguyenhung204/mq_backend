import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CookieOptions, Response } from 'express';
import { AUTH_COOKIE } from '../../common/constants/auth-cookie';
import { AuthTokens } from '../../modules/auth/token.service';

@Injectable()
export class AuthCookieService {
  private readonly accessTtlSeconds: number;
  private readonly refreshTtlSeconds: number;
  private readonly cookieSecure: boolean;
  private readonly cookieDomain: string | undefined;

  constructor(private readonly config: ConfigService) {
    this.accessTtlSeconds = this.config.getOrThrow<number>(
      'jwt.accessTtlSeconds',
    );
    this.refreshTtlSeconds = this.config.getOrThrow<number>(
      'jwt.refreshTtlSeconds',
    );
    this.cookieSecure = this.config.get<boolean>('cookieSecure') === true;
    const domain = this.config.get<string>('cookieDomain')?.trim();
    this.cookieDomain = domain || undefined;
  }

  setAuthCookies(response: Response, tokens: AuthTokens): void {
    response.cookie(
      AUTH_COOKIE.accessToken,
      tokens.accessToken,
      this.buildOptions(this.accessTtlSeconds),
    );
    response.cookie(
      AUTH_COOKIE.refreshToken,
      tokens.refreshToken,
      this.buildOptions(this.refreshTtlSeconds),
    );
  }

  clearAuthCookies(response: Response): void {
    response.clearCookie(
      AUTH_COOKIE.accessToken,
      this.buildOptions(0),
    );
    response.clearCookie(
      AUTH_COOKIE.refreshToken,
      this.buildOptions(0),
    );
  }

  private buildOptions(maxAgeSeconds: number): CookieOptions {
    const options: CookieOptions = {
      httpOnly: true,
      secure: this.cookieSecure,
      sameSite: 'lax',
      path: '/',
      maxAge: maxAgeSeconds * 1000,
    };
    if (this.cookieDomain) {
      options.domain = this.cookieDomain;
    }
    return options;
  }
}
