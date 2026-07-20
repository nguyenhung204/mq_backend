import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Resend } from 'resend';
import { MemoryStore, MailJob, MailJobType } from '../../infra/memory/memory.store';
import { BullmqDualHost } from '../queue/bullmq-dual.host';
import { MAIL_SEND_QUEUE } from '../queue/queue-backend';
import { renderMailJob } from './mail.templates';

export type { MailJob, MailJobType };

type MailJobPayload = MailJob & Record<string, unknown>;

/**
 * Mail queue: always records jobs in MemoryStore (tests peek OTP codes).
 * Delivery: inline fire-and-forget (memory) or BullMQ worker (QUEUE_BACKEND=bullmq).
 */
@Injectable()
export class MailQueueService
  extends BullmqDualHost<MailJobPayload>
  implements OnModuleInit, OnModuleDestroy
{
  private readonly resend: Resend | null;
  private readonly from: string;
  private readonly enabled: boolean;

  constructor(private readonly store: MemoryStore) {
    super(MAIL_SEND_QUEUE, MailQueueService.name);
    const apiKey = process.env.RESEND_API_KEY?.trim();
    this.from = process.env.MAIL_FROM?.trim() || 'MQ Shopping <onboarding@resend.dev>';
    this.enabled =
      Boolean(apiKey) &&
      process.env.NODE_ENV !== 'test' &&
      process.env.MAIL_PROVIDER !== 'noop';
    this.resend = this.enabled && apiKey ? new Resend(apiKey) : null;
  }

  async onModuleInit(): Promise<void> {
    await this.maybeInitFromEnv();
  }

  async onModuleDestroy(): Promise<void> {
    await this.cleanup();
  }

  async enqueue(job: MailJob): Promise<void> {
    this.store.mailJobs.push(job);
    this.logger.debug(`mail.enqueued type=${job.type} to=${job.to}`);
    if (
      process.env.OTP_LOG_PLAINTEXT === '1' &&
      process.env.NODE_ENV !== 'test' &&
      job.payload?.code != null
    ) {
      this.logger.log(`OTP_LOG type=${job.type} to=${job.to} code=${job.payload.code}`);
    }
    await this.dispatchAsync('mail.send', job as MailJobPayload);
  }

  protected async handle(data: MailJobPayload): Promise<void> {
    await this.deliver(data);
  }

  private async deliver(job: MailJob): Promise<void> {
    if (!this.resend) {
      this.logger.debug(`mail.skipped (no Resend) type=${job.type} to=${job.to}`);
      return;
    }
    try {
      const rendered = renderMailJob(job);
      const { data, error } = await this.resend.emails.send({
        from: this.from,
        to: [job.to],
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
      });
      if (error) {
        this.logger.error(`mail.failed type=${job.type} to=${job.to}: ${error.message}`);
        return;
      }
      this.logger.log(`mail.sent type=${job.type} to=${job.to} id=${data?.id ?? 'unknown'}`);
    } catch (err) {
      this.logger.error(
        `mail.failed type=${job.type} to=${job.to}: ${(err as Error).message}`,
      );
    }
  }

  listJobs(): MailJob[] {
    return [...this.store.mailJobs];
  }
}

@Injectable()
export class MailProcessor {
  constructor(private readonly queue: MailQueueService) {}

  /** Compatibility entry — enqueues through MailQueueService. */
  async handle(job: MailJob): Promise<void> {
    await this.queue.enqueue(job);
  }
}
