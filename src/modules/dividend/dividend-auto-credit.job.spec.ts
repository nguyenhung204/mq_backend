import 'reflect-metadata';
import { SETTLEMENT_IANA_TZ } from '../commission/settlement-time';
import { CronJobsService } from '../admin-dashboard/cron-jobs.service';
import { DIVIDEND_AUTO_CREDIT_CRON, DividendAutoCreditJob } from './dividend-auto-credit.job';

describe('DividendAutoCreditJob', () => {
  const mk = (runAll: jest.Mock) => {
    const audit = { error: jest.fn(), info: jest.fn(), warn: jest.fn() };
    return { job: new DividendAutoCreditJob({ runAll } as never, audit as never), audit };
  };

  it('is an hourly @Cron in the settlement time zone and the registry lists it with the very same expression', () => {
    const proto = DividendAutoCreditJob.prototype as unknown as Record<string, () => void>;
    const opts = Reflect.getMetadata('SCHEDULE_CRON_OPTIONS', proto.runScheduled);
    expect(opts).toMatchObject({ cronTime: DIVIDEND_AUTO_CREDIT_CRON, timeZone: SETTLEMENT_IANA_TZ });
    expect(DIVIDEND_AUTO_CREDIT_CRON).toBe('11 * * * *');
    const entry = new CronJobsService().getAll().find((j) => j.id === 'dividend-auto-credit')!;
    expect(entry.cronExpression).toBe(DIVIDEND_AUTO_CREDIT_CRON);
    expect(entry.timezone).toBe(SETTLEMENT_IANA_TZ);
  });

  it('delegates to the service, and never lets an error escape the cron callback (it is audited)', async () => {
    const ok = mk(jest.fn(async () => [{ quarter: '2026Q3' }]));
    await expect(ok.job.run()).resolves.toEqual([{ quarter: '2026Q3' }]);
    const bad = mk(jest.fn(async () => {
      throw new Error('db down');
    }));
    await expect(bad.job.runScheduled()).resolves.toBeUndefined();
    expect(bad.audit.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'admin.dividend.settlement.run', outcome: 'failure', reason: 'db down' }));
  });

  it('does not start a second run in the same process while one is still going (and frees the guard afterwards, also after an error)', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const runAll = jest.fn(async () => {
      await gate;
      return [];
    });
    const { job } = mk(runAll);
    const first = job.run();
    expect(await job.run()).toEqual([]);
    expect(runAll).toHaveBeenCalledTimes(1);
    release();
    await first;
    await job.run();
    expect(runAll).toHaveBeenCalledTimes(2);
    runAll.mockRejectedValueOnce(new Error('x'));
    await job.run();
    await job.run();
    expect(runAll).toHaveBeenCalledTimes(4);
  });
});
