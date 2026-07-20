import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ResponseInterceptor } from './common/http/response.interceptor';
import { RedisModule } from './common/redis/redis.nest.module';
import { AuthModule } from './modules/auth/auth.module';
import { JwtAuthGuard, PermissionsGuard } from './modules/auth/guards/jwt-auth.guard';
import { PrismaModule } from './prisma/prisma.module';

/**
 * Slice: 001 registration flow only.
 * Other domain modules stay on local backup/full-monolith until follow-up PRs.
 */
@Module({
  imports: [
    PrismaModule,
    RedisModule,
    AuthModule,
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }]),
  ],
  providers: [
    { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AppModule {}
