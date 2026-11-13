import { MONEY_ACTION_PREFIXES } from './audit-actions';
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

  it.each([
    [undefined, 365, false],
    ['', 365, false],
    ['365', 365, false],
    ['90', 90, false],
    [' 730 ', 730, false],
    ['36500', 36500, false],
    ['89', 365, true],
    ['10', 365, true],
    ['0', 365, true],
    ['-5', 365, true],
    ['abc', 365, true],
    ['1e3', 365, true],
    ['1.5', 365, true],
    ['36501', 365, true],
    ['99999999999999999999', 365, true],
    ['NaN', 365, true],
  ])('AUDIT_MONEY_RETENTION_DAYS=%j -> %d days (warning=%s)', (raw, days, warn) => {
    const r = AuditCleanupJob.parseMoneyRetention(raw);
    expect(r.days).toBe(days);
    expect(Boolean(r.warning)).toBe(warn);
  });

  it('an invalid value is warned about at startup and never yields an Invalid Date', async () => {
    process.env.AUDIT_MONEY_RETENTION_DAYS = '99999999999999999999';
    try {
      const warn = jest.fn();
      const query = jest.fn().mockResolvedValue(undefined);
      const job = new AuditCleanupJob({ query } as never, { info: jest.fn(), error: jest.fn(), warn } as never);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('AUDIT_MONEY_RETENTION_DAYS'));
      await job.purgeOldAuditLogs();
      const params = query.mock.calls[0][1] as Date[];
      expect(Number.isNaN((params[0] as Date).getTime())).toBe(false);
      expect(Number.isNaN((params[3] as Date).getTime())).toBe(false);
    } finally {
      delete process.env.AUDIT_MONEY_RETENTION_DAYS;
    }
  });

  it('buildPurge: exact cutoffs, retained list and money prefixes are the parameters', () => {
    const now = new Date('2026-11-13T00:00:00Z');
    const { params, sql } = AuditCleanupJob.buildPurge(now, 400);
    expect((params[0] as Date).toISOString()).toBe('2026-08-15T00:00:00.000Z'); // -90d
    expect((params[3] as Date).toISOString()).toBe('2025-10-09T00:00:00.000Z'); // -400d
    expect(params[1]).toEqual([...AuditCleanupJob.RETAINED_ACTIONS]);
    expect(params[2]).toEqual([...MONEY_ACTION_PREFIXES]);
    expect(sql).toMatch(/action <> ALL\(\$2::text\[\]\)/);
    expect(sql).toMatch(/ts < \$1 AND NOT EXISTS/);
    expect(sql).toMatch(/ts < \$4 AND EXISTS/);
  });
});

/**
 * Real-Postgres check of the purge SQL per action category. Gated: set
 * TEST_DB_URL to a throwaway database (the audit_logs table is recreated).
 */
const DB_URL = process.env.TEST_DB_URL;
(DB_URL ? describe : describe.skip)('AuditCleanupJob purge on real Postgres', () => {
  jest.setTimeout(60000);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { DataSource } = require('typeorm') as typeof import('typeorm');
  let ds: import('typeorm').DataSource;
  beforeAll(async () => {
    ds = new DataSource({ type: 'postgres', url: DB_URL });
    await ds.initialize();
    await ds.query(`DROP TABLE IF EXISTS audit_logs`);
    await ds.query(`CREATE TABLE audit_logs (id serial primary key, ts timestamptz not null, action varchar(120) not null)`);
  });
  afterAll(async () => {
    await ds.query(`DROP TABLE IF EXISTS audit_logs`);
    await ds.destroy();
  });

  const AGES = [30, 89, 91, 200, 364, 366, 1000];
  const survivors = async (action: string) =>
    (
      await ds.query(
        `SELECT extract(day from now() - ts)::int AS age FROM audit_logs WHERE action = $1 ORDER BY age`,
        [action],
      )
    ).map((r: { age: number }) => r.age);

  it('generic 90d, money 365d, retained forever, lookalikes are generic', async () => {
    const money = ['admin.wallet.payout.resolve', 'fx.rates.update', 'settlement.void_on_refund', 'wallet.transfer', 'rma.approve', 'order.payment.force_paid', 'admin.mlm.commissions.run_monthly', 'mlm.rank.auto_promote', 'shop.bank_info.update'];
    const generic = ['admin.user.update', 'auth.logout', 'wallets.x', 'fx_rates', 'wallet%x', 'order.status.update'];
    const retained = [...AuditCleanupJob.RETAINED_ACTIONS];
    await ds.query(`DELETE FROM audit_logs`);
    for (const a of [...money, ...generic, ...retained])
      for (const age of AGES)
        await ds.query(`INSERT INTO audit_logs(ts, action) VALUES (now() - ($1 || ' days')::interval, $2)`, [String(age), a]);
    delete process.env.AUDIT_MONEY_RETENTION_DAYS;
    const job = new AuditCleanupJob(ds as never, { info: jest.fn(), error: jest.fn(), warn: jest.fn() } as never);
    await job.purgeOldAuditLogs();
    for (const a of money) expect({ a, s: await survivors(a) }).toEqual({ a, s: [30, 89, 91, 200, 364] });
    for (const a of generic) expect({ a, s: await survivors(a) }).toEqual({ a, s: [30, 89] });
    for (const a of retained) expect({ a, s: await survivors(a) }).toEqual({ a, s: AGES });
  });
});
