import { Global, Module } from '@nestjs/common';
import { MemoryStore } from '../../infra/memory/memory.store';
import { RedisClientService } from './redis.module';

@Global()
@Module({
  providers: [
    {
      provide: MemoryStore,
      useFactory: () => {
        const store = new MemoryStore();
        store.seedDefaultRoles();
        store.seedDefaultCategories();
        return store;
      },
    },
    RedisClientService,
  ],
  exports: [MemoryStore, RedisClientService],
})
export class RedisModule {}
