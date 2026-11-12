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
});
