import { Module } from '@nestjs/common';
import { MailProcessor, MailQueueService } from '../../common/mail/mail.processor';
import { RedisModule } from '../../common/redis/redis.nest.module';
import { PrismaModule } from '../../prisma/prisma.module';
import { AuditService } from '../users/audit.service';
import { AuthController } from './auth.controller';
import { AuthRepository } from './auth.repository';
import { AuthService } from './auth.service';
import { JwtAuthGuard, PermissionsGuard } from './guards/jwt-auth.guard';
import { OtpService } from './otp.service';
import { AuthPrismaStore } from './persistence/auth-prisma.store';
import { SessionService } from './session.service';
import { JwtStrategy } from './strategies/jwt.strategy';

@Module({
  imports: [RedisModule, PrismaModule],
  controllers: [AuthController],
  providers: [
    AuthPrismaStore,
    AuthService,
    AuthRepository,
    OtpService,
    SessionService,
    JwtStrategy,
    JwtAuthGuard,
    PermissionsGuard,
    MailQueueService,
    MailProcessor,
    AuditService,
  ],
  exports: [
    AuthPrismaStore,
    AuthService,
    AuthRepository,
    OtpService,
    SessionService,
    JwtAuthGuard,
    PermissionsGuard,
    MailQueueService,
    AuditService,
  ],
})
export class AuthModule {}
