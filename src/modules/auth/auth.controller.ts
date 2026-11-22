import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request, Response } from 'express';
import { AUTH_COOKIE } from '../../common/constants/auth-cookie';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UnauthorizedAccessException } from '../../common/errors/domain.exceptions';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AuthCookieService } from './auth-cookie.service';
import { AuthService } from './auth.service';
import { DeclineSubAccountDto } from './dto/decline-sub-account.dto';
import { ForgotPasswordRequestDto } from './dto/forgot-password-request.dto';
import { ForgotPasswordResetDto } from './dto/forgot-password-reset.dto';
import { RegisterDto } from './dto/register.dto';
import { ResendOtpDto } from './dto/resend-otp.dto';
import { LoginDto } from './dto/login.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import { AuthUser } from './strategies/jwt.strategy';

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly authCookieService: AuthCookieService,
  ) {}

  @Post('register')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Start registration — send OTP' })
  register(@Body() dto: RegisterDto) {
    return this.authService.startRegistration(
      dto.email,
      dto.fullName,
      dto.referrerCode,
      dto.regionCode,
      dto.inviteToken,
    );
  }

  @Post('register/verify-otp')
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Complete registration — cookies + user profile' })
  async verifyOtp(
    @Body() dto: VerifyOtpDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.authService.verifyRegistrationOtp(
      dto.email,
      dto.otp,
      dto.password,
    );
    this.authCookieService.setAuthCookies(response, result.tokens);
    return {
      message: result.message,
      data: result.data,
    };
  }

  @Post('register/resend-otp')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @ApiOperation({ summary: 'Resend registration OTP' })
  resendOtp(@Body() dto: ResendOtpDto) {
    return this.authService.resendRegistrationOtp(dto.email);
  }

  @Post('forgot-password/request-otp')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Request password-reset OTP' })
  requestPasswordReset(@Body() dto: ForgotPasswordRequestDto) {
    return this.authService.requestPasswordResetOtp(dto.email);
  }

  @Post('sub-account/decline')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'C4: decline the sub-account an owner reserved for this e-mail (code from the e-mail; the claim itself is forgot-password/reset, which also sets the password)',
  })
  declineSubAccount(@Body() dto: DeclineSubAccountDto) {
    return this.authService.declineSubAccount(dto.email, dto.code);
  }

  @Post('forgot-password/reset')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Verify OTP and set new password' })
  async resetPassword(
    @Body() dto: ForgotPasswordResetDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.authService.resetPassword(
      dto.email,
      dto.code,
      dto.newPassword,
    );
    this.authCookieService.clearAuthCookies(response);
    return result;
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Login — set auth cookies' })
  async login(
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.authService.login(dto.email, dto.password);
    this.authCookieService.setAuthCookies(response, result.tokens);
    return {
      message: result.message,
      data: result.data,
    };
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rotate refresh token from cookie' })
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const refreshToken = request.cookies?.[AUTH_COOKIE.refreshToken];
    if (typeof refreshToken !== 'string' || !refreshToken) {
      throw new UnauthorizedAccessException('Invalid refresh token');
    }

    const result = await this.authService.refresh(refreshToken);
    this.authCookieService.setAuthCookies(response, result.tokens);
    return {
      message: result.message,
      data: result.data,
    };
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ApiCookieAuth()
  @ApiOperation({ summary: 'Logout and clear auth cookies' })
  async logout(
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.authService.logout(user.id);
    this.authCookieService.clearAuthCookies(response);
    return result;
  }
}
