import { Global, Module } from '@nestjs/common';
import { MemoryStore } from '../../infra/memory/memory.store';
import { InMemoryOrderQueue } from './in-memory-order.queue';

/**
 * Shared queue helpers. Month-end uses `CommissionMonthEndQueue` (memory | bullmq).
 * Order/finance still use InMemoryOrderQueue until migrated.
 */
@Global()
@Module({
  providers: [InMemoryOrderQueue],
  exports: [InMemoryOrderQueue],
})
export class QueueModule {
  static forRoot(_opts?: { redisUrl?: string }) {
    return {
      module: QueueModule,
      providers: [
        {
          provide: MemoryStore,
          useFactory: () => new MemoryStore(),
        },
        InMemoryOrderQueue,
      ],
      exports: [InMemoryOrderQueue],
    };
  }
}
