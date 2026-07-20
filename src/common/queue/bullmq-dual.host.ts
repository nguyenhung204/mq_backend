import { Logger } from '@nestjs/common';
import { Job, Queue, QueueEvents, Worker } from 'bullmq';
import { resolveQueueBackend, type QueueBackend } from './queue-backend';

export type BullmqConnectionOpts = { url: string; maxRetriesPerRequest: null };

export function bullmqConnection(redisUrl: string): BullmqConnectionOpts {
  return { url: redisUrl, maxRetriesPerRequest: null };
}

/** Shared lifecycle for dual-mode (memory | bullmq) job hosts. */
export abstract class BullmqDualHost<T extends Record<string, unknown>> {
  protected readonly logger: Logger;
  protected readonly backend: QueueBackend;
  protected queue: Queue<T> | null = null;
  protected worker: Worker<T> | null = null;
  protected events: QueueEvents | null = null;
  protected active = false;

  constructor(
    protected readonly queueName: string,
    loggerContext: string,
  ) {
    this.backend = resolveQueueBackend();
    this.logger = new Logger(loggerContext);
  }

  getBackend(): QueueBackend {
    return this.backend;
  }

  isBullmqActive(): boolean {
    return this.backend === 'bullmq' && this.active && this.queue != null;
  }

  /** Override: process one job payload. */
  protected abstract handle(data: T): Promise<void>;

  async maybeInitFromEnv(): Promise<void> {
    if (this.backend !== 'bullmq') {
      this.logger.debug(`QUEUE_BACKEND=memory — ${this.queueName} inline/memory`);
      return;
    }
    if (process.env.NODE_ENV === 'test' && process.env.QUEUE_E2E !== '1') {
      this.logger.debug(`test without QUEUE_E2E — skip BullMQ for ${this.queueName}`);
      return;
    }
    await this.connect(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379');
  }

  async connect(redisUrl: string): Promise<void> {
    await this.cleanup();
    const base = bullmqConnection(redisUrl);

    this.queue = new Queue<T>(this.queueName, {
      connection: { ...base },
      defaultJobOptions: {
        removeOnComplete: 100,
        removeOnFail: 50,
        attempts: 2,
        backoff: { type: 'exponential', delay: 1000 },
      },
    });
    this.events = new QueueEvents(this.queueName, { connection: { ...base } });
    await this.events.waitUntilReady();

    this.worker = new Worker<T>(
      this.queueName,
      async (job: Job<T>) => {
        await this.handle(job.data);
      },
      { connection: { ...base }, concurrency: 2 },
    );
    this.worker.on('failed', (job, err) => {
      this.logger.warn(`${this.queueName} job failed id=${job?.id}: ${err.message}`);
    });

    this.active = true;
    this.logger.log(`BullMQ ready (${this.queueName})`);
  }

  /**
   * Enqueue on BullMQ (optionally wait), or run handle() inline when memory.
   */
  async dispatch(
    jobName: string,
    data: T,
    opts?: { wait?: boolean; jobId?: string },
  ): Promise<void> {
    if (this.backend === 'bullmq') {
      if (!this.isBullmqActive()) {
        const { ServiceUnavailableException } = await import('@nestjs/common');
        throw new ServiceUnavailableException({
          code: 'QUEUE_UNAVAILABLE',
          message: `BullMQ queue ${this.queueName} is not available`,
        });
      }
      const job = await this.queue!.add(jobName as never, data as never, {
        jobId: opts?.jobId,
      });
      if (opts?.wait !== false) {
        await job.waitUntilFinished(this.events!);
      }
      return;
    }
    await this.handle(data);
  }

  /** Fire-and-forget on bullmq; inline handle on memory or if BullMQ not connected yet. */
  async dispatchAsync(jobName: string, data: T): Promise<void> {
    if (this.backend === 'bullmq' && this.isBullmqActive()) {
      await this.dispatch(jobName, data, { wait: false });
      return;
    }
    if (this.backend === 'bullmq' && !this.isBullmqActive()) {
      this.logger.debug(
        `${this.queueName} bullmq inactive — inline handle (fire-and-forget)`,
      );
    }
    void this.handle(data).catch((err) =>
      this.logger.warn(`${this.queueName} inline failed: ${(err as Error).message}`),
    );
  }

  async cleanup(): Promise<void> {
    this.active = false;
    if (this.worker) {
      await this.worker.close().catch(() => undefined);
      this.worker = null;
    }
    if (this.events) {
      await this.events.close().catch(() => undefined);
      this.events = null;
    }
    if (this.queue) {
      await this.queue.close().catch(() => undefined);
      this.queue = null;
    }
  }
}
