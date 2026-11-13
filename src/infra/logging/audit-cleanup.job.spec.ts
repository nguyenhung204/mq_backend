import { AuditCleanupJob } from './audit-cleanup.job';

describe('AuditCleanupJob retention', () => {
  it('keeps money-integrity records past the generic 90-day window', async () => {
    const query = jest.fn().mockResolvedValue(undefined);
    const job = new AuditCleanupJob({ query } as never, { info: jest.fn(), error: jest.fn() } as never);
    await job.purgeOldAuditLogs();
    const [sql, params] = query.mock.calls[0];
    expect(sql).toMatch(/action <> ALL\(\$2::text\[\]\)/);
    expect(params[1]).toEqual(
      expect.arrayContaining([
        'commission.late_order',
        'commission.reversal.failed',
        'admin.wallet.payout.unreconciled',
      ]),
    );
  });

  it('purges money actions only after AUDIT_MONEY_RETENTION_DAYS (S1)', async () => {
    const query = jest.fn().mockResolvedValue(undefined);
    const job = new AuditCleanupJob({ query } as never, { info: jest.fn(), error: jest.fn() } as never);
    const before = Date.now();
    await job.purgeOldAuditLogs();
    const [sql, params] = query.mock.calls[0];
    const day = 24 * 60 * 60 * 1000;
    const generic: Date = params[0];
    const money: Date = params[3];
    // generic cutoff ~90d, money cutoff ~365d (default), money older than generic
    expect(Math.round((before - generic.getTime()) / day)).toBe(90);
    expect(Math.round((before - money.getTime()) / day)).toBe(365);
    expect(params[2]).toEqual(expect.arrayContaining(['fx.', 'settlement.', 'admin.commission.']));
    expect(sql).toMatch(/ts < \$4 AND EXISTS/);
  });

  it('parses AUDIT_MONEY_RETENTION_DAYS with a floor at the generic window', () => {
    expect(AuditCleanupJob.moneyRetentionDays(undefined)).toBe(365);
    expect(AuditCleanupJob.moneyRetentionDays('abc')).toBe(365);
    expect(AuditCleanupJob.moneyRetentionDays('0')).toBe(365);
    expect(AuditCleanupJob.moneyRetentionDays('730')).toBe(730);
    expect(AuditCleanupJob.moneyRetentionDays('10')).toBe(90);
  });
});
