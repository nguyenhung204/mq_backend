import { Injectable } from '@nestjs/common';
import CronExpressionParser from 'cron-parser';
import {
  SETTLEMENT_IANA_TZ,
  SETTLEMENT_TIMEZONE,
} from '../commission/settlement-time';

/** Ops / settlement wall clocks — customer-signed GMT+8 (TIME-001). */
const CRON_TZ = SETTLEMENT_IANA_TZ;

export type CronJobCategory =
  | 'orders'
  | 'commission'
  | 'mlm'
  | 'marketing'
  | 'compliance';

export interface CronJobInfo {
  id: string;
  name: string;
  description: string;
  category: CronJobCategory;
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
 * Static registry of all scheduled jobs.
 * Keep in sync with every Nest `@Cron(...)` (same expression + timeZone).
 * name/description are plain-language fallbacks; Admin UI prefers i18n.
 */
const CRON_JOBS_REGISTRY: CronJobRegistryEntry[] = [
  {
    id: 'order-expiry',
    name: 'Flag slow paid shipping',
    description:
      'Daily 03:00 GMT+8: escalate paid orders with no shipping progress (72h). Also retries unpaid-no-bill cancels. Up to 100 orders per type each run.',
    category: 'orders',
    cronExpression: '0 3 * * *',
    schedule: `Every day at 03:00 ${SETTLEMENT_TIMEZONE}`,
    timezone: CRON_TZ,
    timezoneLabel: SETTLEMENT_TIMEZONE,
  },
  {
    id: 'order-payment-hourly',
    name: 'Unpaid bill cancel and payment-proof SLA',
    description:
      'Hourly GMT+8: auto-cancel PENDING with no payment proof after 72 elapsed hours; escalate seller bill review after 48 hours from first upload.',
    category: 'orders',
    cronExpression: '0 * * * *',
    schedule: `Every hour ${SETTLEMENT_TIMEZONE}`,
    timezone: CRON_TZ,
    timezoneLabel: SETTLEMENT_TIMEZONE,
  },
  {
    id: 'order-proof-retention',
    name: 'Delete expired order proof files',
    description:
      'Daily 03:00 GMT+8: payment bills of completed (delivered) orders are deleted from the day after the 2-year anniversary of completion, with a notice 30 days before; RMA evidence and refund proofs are kept 2 years from upload, with notices 30 and 15 days before.',
    category: 'orders',
    cronExpression: '0 3 * * *',
    schedule: `Every day at 03:00 ${SETTLEMENT_TIMEZONE}`,
    timezone: CRON_TZ,
    timezoneLabel: SETTLEMENT_TIMEZONE,
  },
  {
    id: 'stale-bill-orders',
    name: 'Remind sellers about unhandled payment proofs',
    description:
      'Daily 09:00 GMT+8: PENDING orders whose payment proof has waited over a day get one reminder to the seller and the needs-handling flag (after 48h); when the auto-cancel setting is on, orders unhandled for that many days are cancelled and stock released.',
    category: 'orders',
    cronExpression: '0 9 * * *',
    schedule: `Every day at 09:00 ${SETTLEMENT_TIMEZONE}`,
    timezone: CRON_TZ,
    timezoneLabel: SETTLEMENT_TIMEZONE,
  },
  {
    id: 'backup-daily',
    name: 'Daily database backup',
    description:
      'Daily 23:00 GMT+8 (only when BACKUP_DAILY_ENABLED is on): queue a full backup with the system actor; keep the newest 7 successful scheduled backups and delete the stored file of older ones. Manual backups are never deleted.',
    category: 'compliance',
    cronExpression: '0 23 * * *',
    schedule: `Every day at 23:00 ${SETTLEMENT_TIMEZONE}`,
    timezone: CRON_TZ,
    timezoneLabel: SETTLEMENT_TIMEZONE,
  },
  {
    id: 'order-sales-eligible',
    name: 'Mark orders ready for sales totals',
    description:
      'Hourly: after delivery and the 7-day return window (with no open return), mark the order ready for commissions and reconciliation.',
    category: 'orders',
    cronExpression: '0 * * * *',
    schedule: `Every hour ${SETTLEMENT_TIMEZONE}`,
    timezone: CRON_TZ,
    timezoneLabel: SETTLEMENT_TIMEZONE,
  },
  {
    id: 'rma-sla',
    name: 'Nudge overdue returns',
    description:
      'Hourly: move return steps that are stuck too long; if the seller refuses a refund without a dispute, require them to ship the item back to the buyer.',
    category: 'orders',
    cronExpression: '0 * * * *',
    schedule: `Every hour ${SETTLEMENT_TIMEZONE}`,
    timezone: CRON_TZ,
    timezoneLabel: SETTLEMENT_TIMEZONE,
  },
  {
    id: 'monthly-commission',
    name: "Calculate last month's commissions",
    description:
      'On the 1st each month (Taiwan time): calculate team commissions for the month just ended. Platform-wide rewards are handled separately by quarter.',
    category: 'commission',
    cronExpression: '0 2 1 * *',
    schedule: `1st of each month at 02:00 ${SETTLEMENT_TIMEZONE}`,
    timezone: CRON_TZ,
    timezoneLabel: SETTLEMENT_TIMEZONE,
  },
  {
    id: 'quarterly-global-rank-snapshot',
    name: 'Freeze ranks at quarter end',
    description:
      'On 1 Jan/Apr/Jul/Oct at midnight (Taiwan time): save every member rank when the quarter closes — used for quarterly rewards.',
    category: 'commission',
    cronExpression: '0 0 1 1,4,7,10 *',
    schedule: `1 Jan / Apr / Jul / Oct at 00:00 ${SETTLEMENT_TIMEZONE}`,
    timezone: CRON_TZ,
    timezoneLabel: SETTLEMENT_TIMEZONE,
  },
  {
    id: 'quarterly-global-fund',
    name: 'Pay quarterly platform rewards',
    description:
      'On 1 Jan/Apr/Jul/Oct at 02:00 (Taiwan time): pay platform-wide rewards for the closed quarter into point wallets.',
    category: 'commission',
    cronExpression: '0 2 1 1,4,7,10 *',
    schedule: `1 Jan / Apr / Jul / Oct at 02:00 ${SETTLEMENT_TIMEZONE}`,
    timezone: CRON_TZ,
    timezoneLabel: SETTLEMENT_TIMEZONE,
  },
  {
    id: 'dividend-auto-credit',
    name: 'Credit quarterly dividends',
    description:
      'Hourly at minute 11 (Taiwan time), only while the setting dividendAutoCreditEnabled is on: for every locked dividend quarter that is not settled yet, freeze the report once and credit each franchise owner wallet in its own transaction. Does nothing while the switch is off.',
    category: 'commission',
    cronExpression: '11 * * * *',
    schedule: `Every hour at :11 ${SETTLEMENT_TIMEZONE}`,
    timezone: CRON_TZ,
    timezoneLabel: SETTLEMENT_TIMEZONE,
  },
  {
    id: 'rank-reconcile',
    name: 'Catch missed rank promotions',
    description:
      'Daily: re-check active members and promote anyone who qualifies but was not updated earlier.',
    category: 'mlm',
    cronExpression: '0 4 * * *',
    schedule: `Every day at 04:00 ${SETTLEMENT_TIMEZONE}`,
    timezone: CRON_TZ,
    timezoneLabel: SETTLEMENT_TIMEZONE,
  },
  {
    id: 'promotion-expiry',
    name: 'End expired promotions',
    description: 'Hourly: turn off promotions past their end date.',
    category: 'marketing',
    cronExpression: '0 * * * *',
    schedule: `Every hour ${SETTLEMENT_TIMEZONE}`,
    timezone: CRON_TZ,
    timezoneLabel: SETTLEMENT_TIMEZONE,
  },
  {
    id: 'audit-cleanup',
    name: 'Delete old activity logs',
    description:
      'Daily: remove activity logs older than 90 days to keep storage tidy.',
    category: 'compliance',
    cronExpression: '0 3 * * *',
    schedule: `Every day at 03:00 ${SETTLEMENT_TIMEZONE}`,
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
    }).sort((a, b) => a.nextRunInMs - b.nextRunInMs);
  }

  private getNextRun(expression: string, now: Date, tz: string): Date {
    const cron = CronExpressionParser.parse(expression, {
      currentDate: now,
      tz,
    });
    return cron.next().toDate();
  }
}
