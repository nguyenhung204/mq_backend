import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

/**
 * Optional Prisma access for the production PostgreSQL path (Prisma 7 + pg adapter).
 *
 * MVP repositories still use MemoryStore. Set PERSISTENCE_MODE=prisma (+ DATABASE_URL)
 * and PRISMA_E2E=1 in tests when adapters are ready. Until then this service stays idle.
 */
@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private client: PrismaClient | null = null;
  private pool: Pool | null = null;

  /** Connected PrismaClient, or null when MemoryStore is primary. */
  get clientOrNull(): PrismaClient | null {
    return this.client;
  }

  async onModuleInit(): Promise<void> {
    if (process.env.PERSISTENCE_MODE !== 'prisma') {
      this.logger.debug('PERSISTENCE_MODE≠prisma — PrismaClient not created');
      return;
    }
    if (!process.env.DATABASE_URL) {
      this.logger.warn('DATABASE_URL missing — PrismaClient not created');
      return;
    }
    if (process.env.NODE_ENV === 'test' && process.env.PRISMA_E2E !== '1') {
      this.logger.debug('test env without PRISMA_E2E — skip Prisma connect');
      return;
    }

    try {
      this.pool = new Pool({ connectionString: process.env.DATABASE_URL });
      this.client = new PrismaClient({ adapter: new PrismaPg(this.pool) });
      await this.client.$connect();
      this.logger.log('PrismaClient connected');
    } catch (err) {
      this.logger.warn(
        `Prisma connect failed (MemoryStore remains primary): ${(err as Error).message}`,
      );
      await this.cleanup();
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.cleanup();
  }

  isConnected(): boolean {
    return this.client != null;
  }

  private async cleanup(): Promise<void> {
    if (this.client) {
      await this.client.$disconnect().catch(() => undefined);
      this.client = null;
    }
    if (this.pool) {
      await this.pool.end().catch(() => undefined);
      this.pool = null;
    }
  }
}
