import { Injectable } from '@nestjs/common';
import CronExpressionParser from 'cron-parser';

export interface CronJobInfo {
  id: string;
  name: string;
  description: string;
  cronExpression: string;
  schedule: string;
  nextRunAt: string;
  nextRunInMs: number;
}

/**
 * Static registry of all scheduled cron jobs in the application.
 * Add new entries here when creating new @Cron jobs.
 */
const CRON_JOBS_REGISTRY: Omit<CronJobInfo, 'nextRunAt' | 'nextRunInMs'>[] = [
  {
    id: 'order-expiry',
    name: 'Order Expiry',
    description:
      'Auto-cancel PENDING orders unpaid for 30+ days. Processes up to 100 orders per run.',
    cronExpression: '0 3 * * *',
    schedule: 'Daily at 03:00 UTC',
  },
  {
    id: 'promotion-expiry',
    name: 'Promotion Expiry',
    description:
      'Mark ACTIVE promotions past their endDate as EXPIRED.',
    cronExpression: '0 * * * *',
    schedule: 'Every hour',
  },
  {
    id: 'monthly-commission',
    name: 'Monthly Commission',
    description:
      'Compute TEAM, LOYALTY, and GLOBAL fund commissions for the previous calendar month.',
    cronExpression: '0 2 1 * *',
    schedule: '1st of every month at 02:00 UTC',
  },
  {
    id: 'rank-reconcile',
    name: 'Rank Reconcile',
    description:
      'Scan all active users and promote eligible MLM ranks missed by realtime events.',
    cronExpression: '0 4 * * *',
    schedule: 'Daily at 04:00 UTC',
  },
];

@Injectable()
export class CronJobsService {
  getAll(): CronJobInfo[] {
    const now = new Date();
    return CRON_JOBS_REGISTRY.map((job) => {
      const next = this.getNextRun(job.cronExpression, now);
      return {
        ...job,
        nextRunAt: next.toISOString(),
        nextRunInMs: next.getTime() - now.getTime(),
      };
    });
  }

  private getNextRun(expression: string, now: Date): Date {
    const cron = CronExpressionParser.parse(expression, {
      currentDate: now,
      tz: 'UTC',
    });
    return cron.next().toDate();
  }
}
