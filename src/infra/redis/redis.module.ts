import { Global, Module } from '@nestjs/common';
import { AttemptLimiterService } from './attempt-limiter.service';
import { RedisService } from './redis.service';

@Global()
@Module({
  providers: [RedisService, AttemptLimiterService],
  exports: [RedisService, AttemptLimiterService],
})
export class RedisModule {}
