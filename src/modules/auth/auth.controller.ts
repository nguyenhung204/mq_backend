import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from './auth.service';
import { RegisterDto, ResendOtpDto, VerifyOtpDto } from './dto/register.dto';
import { RefreshTokenDto, SignInDto } from './dto/sign-in.dto';
import { Public } from './guards/jwt-auth.guard';

/** 001 — registration + sign-in (needed for admin/profile HTTP flows). */
@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('register')
  @ApiOperation({ summary: 'Start registration — send OTP' })
  register(@Body() dto: RegisterDto) {
    return this.auth.register(dto);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('register/verify-otp')
  @HttpCode(201)
  @ApiOperation({ summary: 'Verify OTP and create BUYER account' })
  verifyOtp(@Body() dto: VerifyOtpDto) {
    return this.auth.verifyRegistrationOtp(dto);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('register/resend-otp')
  @ApiOperation({ summary: 'Resend registration OTP' })
  resendOtp(@Body() dto: ResendOtpDto) {
    return this.auth.resendRegistrationOtp(dto.email);
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('sign-in')
  @ApiOperation({ summary: 'Sign in — returns Bearer access/refresh tokens' })
  signIn(@Body() dto: SignInDto) {
    return this.auth.signIn(dto);
  }

  @Public()
  @Post('refresh')
  @ApiOperation({ summary: 'Rotate refresh token' })
  refresh(@Body() dto: RefreshTokenDto) {
    return this.auth.refresh(dto.refreshToken);
  }

  @ApiBearerAuth()
  @Post('sign-out')
  @HttpCode(204)
  @ApiOperation({ summary: 'Revoke refresh token' })
  async signOut(@Body() dto: RefreshTokenDto) {
    await this.auth.signOut(dto.refreshToken);
  }
}
