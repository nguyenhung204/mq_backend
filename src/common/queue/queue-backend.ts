export type QueueBackend = 'memory' | 'bullmq';

/** memory (default / Jest) | bullmq (requires REDIS_URL + worker). */
export function resolveQueueBackend(): QueueBackend {
  const raw = (process.env.QUEUE_BACKEND ?? 'memory').toLowerCase();
  if (raw === 'bullmq' || raw === 'redis') return 'bullmq';
  return 'memory';
}

export const COMMISSION_MONTH_END_QUEUE = 'commission-month-end';
export const MAIL_SEND_QUEUE = 'mail-send';
export const FINANCE_REPORT_EXPORT_QUEUE = 'finance-report-export';
export const ORDER_JOBS_QUEUE = 'order-jobs';
export const NOTIFICATION_DISPATCH_QUEUE = 'notification-dispatch';
