import { Injectable } from '@nestjs/common';
import { MemoryStore } from '../../infra/memory/memory.store';

export const ORDER_PENDING_EXPIRY = 'order.pending-expiry';
export const ORDER_NOTIFY_RMA_CREATED = 'order.notify-rma-created';

@Injectable()
export class InMemoryOrderQueue {
  constructor(private readonly store: MemoryStore) {}

  enqueue(name: string, payload: Record<string, unknown> = {}): void {
    this.store.orderQueueJobs.push({
      name,
      payload,
      createdAt: new Date(),
    });
    if (name === ORDER_NOTIFY_RMA_CREATED) {
      this.store.orderNotifyJobs.push({
        type: ORDER_NOTIFY_RMA_CREATED,
        payload,
      });
    }
  }

  list(name?: string) {
    return name
      ? this.store.orderQueueJobs.filter((j) => j.name === name)
      : [...this.store.orderQueueJobs];
  }
}
