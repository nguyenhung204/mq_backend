import { Injectable } from '@nestjs/common';
import CronExpressionParser from 'cron-parser';
import {
  SETTLEMENT_IANA_TZ,
  SETTLEMENT_TIMEZONE,
} from '../commission/settlement-time';

/** Ops / settlement wall clocks — customer-signed GMT+8 (TIME-001). */
const CRON_TZ = SETTLEMENT_IANA_TZ;

export interface CronJobInfo {
  id: string;
  name: string;
  description: string;
  cronExpression: string;
  /** Human schedule label (includes timezone). */
  schedule: string;
  /** IANA zone used for next-run preview (matches Nest @Cron timeZone). */
  timezone: string;
  /** Customer-facing label, e.g. GMT+8 */
  timezoneLabel: string;
  nextRunAt: string;
  nextRunInMs: number;
}

type CronJobRegistryEntry = Omit<CronJobInfo, 'nextRunAt' | 'nextRunInMs'>;

/**
 * Static registry of all scheduled cron jobs in the application.
 * Add new entries here when creating new @Cron jobs — keep `timezone`
 * in sync with the Nest decorator `timeZone` option.
 */
const CRON_JOBS_REGISTRY: CronJobRegistryEntry[] = [
  {
    id: 'order-expiry',
    name: 'Order Expiry',
    description:
      'Auto-cancel PENDING orders unpaid for 3+ days and escalate stale payment/fulfillment reviews. Processes up to 100 orders per queue per run.',
    cronExpression: '0 3 * * *',
    schedule: `Daily at 03:00 ${SETTLEMENT_TIMEZONE}`,
    timezone: CRON_TZ,
    timezoneLabel: SETTLEMENT_TIMEZONE,
  },
  {
    id: 'audit-cleanup',
    name: 'Audit Log Cleanup',
    description: 'Purge audit_logs older than 90 days.',
    cronExpression: '0 3 * * *',
    schedule: `Daily at 03:00 ${SETTLEMENT_TIMEZONE}`,
    timezone: CRON_TZ,
    timezoneLabel: SETTLEMENT_TIMEZONE,
  },
  {
    id: 'promotion-expiry',
    name: 'Promotion Expiry',
    description: 'Mark ACTIVE promotions past their endDate as EXPIRED.',
    cronExpression: '0 * * * *',
    schedule: `Every hour at :00 ${SETTLEMENT_TIMEZONE}`,
    timezone: CRON_TZ,
    timezoneLabel: SETTLEMENT_TIMEZONE,
  },
  {
    id: 'monthly-commission',
    name: 'Monthly Commission',
    description:
      'Compute TEAM, LOYALTY, and GLOBAL fund commissions for the previous GMT+8 calendar month.',
    cronExpression: '0 2 1 * *',
    schedule: `1st of every month at 02:00 ${SETTLEMENT_TIMEZONE}`,
    timezone: CRON_TZ,
    timezoneLabel: SETTLEMENT_TIMEZONE,
  },
  {
    id: 'rank-reconcile',
    name: 'Rank Reconcile',
    description:
      'Scan all active users and promote eligible MLM ranks missed by realtime events.',
    cronExpression: '0 4 * * *',
    schedule: `Daily at 04:00 ${SETTLEMENT_TIMEZONE}`,
    timezone: CRON_TZ,
    timezoneLabel: SETTLEMENT_TIMEZONE,
  },
  {
    id: 'rma-sla',
    name: 'RMA SLA Escalate',
    description:
      'Escalate stalled RMA steps (seller review, ship, receive, inspect, refund, confirm) and auto-close und disputed return rejects.',
    cronExpression: '0 * * * *',
    schedule: `Every hour at :00 ${SETTLEMENT_TIMEZONE}`,
    timezone: CRON_TZ,
    timezoneLabel: SETTLEMENT_TIMEZONE,
  },
  {
    id: 'order-sales-eligible',
    name: 'Order Sales Eligibility',
    description:
      'Mark DELIVERED orders past the 7-day RMA window (no active RMA) as sales-eligible for commission and settlement.',
    cronExpression: '0 * * * *',
    schedule: `Every hour at :00 ${SETTLEMENT_TIMEZONE}`,
    timezone: CRON_TZ,
    timezoneLabel: SETTLEMENT_TIMEZONE,
  },
];

@Injectable()
export class CronJobsService {
  getAll(): CronJobInfo[] {
    const now = new Date();
    return CRON_JOBS_REGISTRY.map((job) => {
      const next = this.getNextRun(job.cronExpression, now, job.timezone);
      return {
        ...job,
        nextRunAt: next.toISOString(),
        nextRunInMs: next.getTime() - now.getTime(),
      };
    });
  }

  private getNextRun(expression: string, now: Date, tz: string): Date {
    const cron = CronExpressionParser.parse(expression, {
      currentDate: now,
      tz,
    });
    return cron.next().toDate();
  }
}
