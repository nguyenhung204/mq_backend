import { Module, forwardRef } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { MlmModule } from '../mlm/mlm.module';
import { RegionsModule } from '../regions/regions.module';
import { SubAccountsCoreModule } from '../sub-accounts/sub-accounts-core.module';
import { UsersModule } from '../users/users.module';
import { WalletModule } from '../wallet/wallet.module';
import { AuthCookieService } from './auth-cookie.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { OtpService } from './otp.service';
import { PasswordService } from './password.service';
import { JwtStrategy } from './strategies/jwt.strategy';
import { TokenService } from './token.service';

@Module({
  imports: [
    forwardRef(() => UsersModule),
    forwardRef(() => WalletModule),
    MlmModule,
    RegionsModule,
    SubAccountsCoreModule,
    PassportModule.register({ defaultStrategy: 'jwt' }),
    JwtModule.register({}),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    AuthCookieService,
    PasswordService,
    OtpService,
    TokenService,
    JwtStrategy,
  ],
  exports: [
    AuthService,
    TokenService,
    PasswordService,
    OtpService,
    AuthCookieService,
  ],
})
export class AuthModule {}
