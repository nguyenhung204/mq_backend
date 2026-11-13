import { AuditLogger } from './audit-logger';

const flush = () => new Promise((r) => setImmediate(r));

describe('AuditLogger persistence (S1)', () => {
  let logger: { info: jest.Mock; warn: jest.Mock; error: jest.Mock };
  let repo: { insert: jest.Mock };
  let audit: AuditLogger;

  beforeEach(() => {
    logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    repo = { insert: jest.fn() };
    audit = new AuditLogger(logger as never, repo as never, { query: jest.fn() } as never);
  });

  it.each([
    'admin.commission.period.mark_paid',
    'fx.rates.update',
    'settlement.void_on_refund',
    'settlement.refund_after_payout',
  ])('persists %s to audit_logs', async (action) => {
    repo.insert.mockResolvedValue({});
    audit.info({ action, actorId: null, actorEmail: 'a@b.c' });
    await flush();
    expect(repo.insert).toHaveBeenCalledWith(expect.objectContaining({ action }));
  });

  it('does not persist non-mutating actions', async () => {
    audit.info({ action: 'auth.login', actorEmail: 'a@b.c' });
    await flush();
    expect(repo.insert).not.toHaveBeenCalled();
  });

  it('logs at error level with the action name and counts a failed insert without throwing', async () => {
    repo.insert.mockRejectedValue(new Error('db down'));
    expect(() =>
      audit.info({ action: 'fx.rates.update', actorEmail: 'a@b.c' }),
    ).not.toThrow();
    await flush();
    expect(audit.getPersistFailureCount()).toBe(1);
    const call = logger.error.mock.calls.find((c) =>
      String(c[1]).includes('fx.rates.update'),
    );
    expect(call).toBeDefined();
    expect(call![0]).toMatchObject({ action: 'fx.rates.update', persistFailures: 1 });
  });
});
