import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';

/**
 * Global Prisma access for upcoming repository migrations.
 * Does not replace MemoryStore until PERSISTENCE_MODE=prisma adapters land.
 */
@Global()
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class PrismaModule {}
