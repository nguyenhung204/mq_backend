import { SETTLEMENT_IANA_TZ } from '../commission/settlement-time';
import { CronJobsService } from './cron-jobs.service';

describe('CronJobsService', () => {
  const jobs = new CronJobsService().getAll();

  it('registers hourly unpaid-proof cancel at GMT+8', () => {
    const hourly = jobs.find((j) => j.id === 'order-payment-hourly');
    expect(hourly).toMatchObject({
      cronExpression: '0 * * * *',
      timezone: SETTLEMENT_IANA_TZ,
    });
  });

  it('keeps daily 03:00 paid-no-ship / unpaid retry', () => {
    const daily = jobs.find((j) => j.id === 'order-expiry');
    expect(daily).toMatchObject({
      cronExpression: '0 3 * * *',
      timezone: SETTLEMENT_IANA_TZ,
    });
  });

  it('registers daily proof retention at 03:00 GMT+8', () => {
    const retention = jobs.find((j) => j.id === 'order-proof-retention');
    expect(retention).toMatchObject({
      cronExpression: '0 3 * * *',
      timezone: SETTLEMENT_IANA_TZ,
    });
  });

  it('registers the daily stale-bill job at 09:00 GMT+8', () => {
    expect(jobs.find((j) => j.id === 'stale-bill-orders')).toMatchObject({
      cronExpression: '0 9 * * *',
      timezone: SETTLEMENT_IANA_TZ,
    });
  });

  it('registers the daily backup at 23:00 GMT+8', () => {
    expect(jobs.find((j) => j.id === 'backup-daily')).toMatchObject({
      cronExpression: '0 23 * * *',
      timezone: SETTLEMENT_IANA_TZ,
    });
  });
});
