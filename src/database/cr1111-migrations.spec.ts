import { SystemSettings1724700000000 } from './migrations/1724700000000-SystemSettings';
import { ProofRetentionAnniversary1724710000000 } from './migrations/1724710000000-ProofRetentionAnniversary';
import { StaleBillReminder1724720000000 } from './migrations/1724720000000-StaleBillReminder';
import { BackupScheduled1724730000000 } from './migrations/1724730000000-BackupScheduled';
import { DividendRates1724740000000 } from './migrations/1724740000000-DividendRates';
import { DividendSlots1724750000000 } from './migrations/1724750000000-DividendSlots';
import { AppendOnlyTruncateGuard1724760000000 } from './migrations/1724760000000-AppendOnlyTruncateGuard';
import { PaymentReuploadedAt1724770000000 } from './migrations/1724770000000-PaymentReuploadedAt';
import { OrderPaidAtHistory1724780000000 } from './migrations/1724780000000-OrderPaidAtHistory';
import { OrderRefundCommissionState1724790000000 } from './migrations/1724790000000-OrderRefundCommissionState';
import { RefundCases1724800000000 } from './migrations/1724800000000-RefundCases';

const run = async (
  m: { up: (q: never) => Promise<void>; down: (q: never) => Promise<void> },
  dir: 'up' | 'down',
) => {
  const sql: string[] = [];
  await m[dir]({ query: async (q: string) => void sql.push(q) } as never);
  return sql.join('\n');
};

describe('CR 11/11 phase A migrations are additive and idempotent', () => {
  const all = [
    new SystemSettings1724700000000(),
    new ProofRetentionAnniversary1724710000000(),
    new StaleBillReminder1724720000000(),
    new BackupScheduled1724730000000(),
    new DividendRates1724740000000(),
    new DividendSlots1724750000000(),
    new AppendOnlyTruncateGuard1724760000000(),
    new PaymentReuploadedAt1724770000000(),
    new OrderPaidAtHistory1724780000000(),
    new OrderRefundCommissionState1724790000000(),
    new RefundCases1724800000000(),
  ];

  it('are named with a timestamp after the last phase 3 migration', () => {
    for (const m of all) {
      expect(Number(m.name.slice(-13))).toBeGreaterThan(1724630000000);
    }
  });

  it.each(all.map((m) => [m.name, m] as const))('%s up: no destructive statements, everything guarded', async (_n, m) => {
    const sql = await run(m, 'up');
    // the truncate GUARD (trigger + message) is not a truncate
    expect(sql.replace(/BEFORE TRUNCATE|TRUNCATE is not allowed/g, '')).not.toMatch(/\bDELETE\s+FROM\b|\bUPDATE\s+"?\w+"?\s+SET\b|\bTRUNCATE\b|\bDROP TABLE\b|\bDROP COLUMN\b/i);
    for (const stmt of sql.split(/\n(?=\s*(?:CREATE|ALTER|DROP))/)) {
      if (/CREATE TABLE|ADD COLUMN|CREATE INDEX|CREATE UNIQUE INDEX/i.test(stmt)) {
        expect(stmt).toMatch(/IF NOT EXISTS/i);
      }
    }
  });

  it('SystemSettings up creates two tables, an index and the append-only trigger; down removes only them', async () => {
    const m = all[0];
    const up = await run(m, 'up');
    expect(up).toMatch(/CREATE TABLE IF NOT EXISTS "system_settings"/);
    expect(up).toMatch(/CREATE TABLE IF NOT EXISTS "system_settings_history"/);
    expect(up).toMatch(/BEFORE UPDATE OR DELETE ON "system_settings_history"/);
    expect(up).toMatch(/DROP TRIGGER IF EXISTS "trg_system_settings_history_append_only"/); // re-runnable
    const down = await run(m, 'down');
    expect(down).toMatch(/DROP TABLE IF EXISTS "system_settings_history"/);
    expect(down).toMatch(/DROP TABLE IF EXISTS "system_settings"\s*$/);
    expect(down).not.toMatch(/\borders\b|\busers\b/);
  });

  it('ProofRetentionAnniversary adds two nullable columns; down drops only them', async () => {
    const m = all[1];
    const up = await run(m, 'up');
    expect(up).toMatch(/ADD COLUMN IF NOT EXISTS "notice_before_30d_at" TIMESTAMPTZ NULL/);
    expect(up).toMatch(/ADD COLUMN IF NOT EXISTS "notice_before_15d_at" TIMESTAMPTZ NULL/);
    expect(up).not.toMatch(/NOT NULL|DEFAULT/i);
    const down = await run(m, 'down');
    expect(down).toMatch(/DROP COLUMN IF EXISTS "notice_before_15d_at"/);
    expect(down).toMatch(/DROP COLUMN IF EXISTS "notice_before_30d_at"/);
  });

  it('StaleBillReminder adds one nullable date column to orders without a default', async () => {
    const m = all[2];
    const up = await run(m, 'up');
    expect(up).toMatch(/ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "stale_bill_reminded_on" date NULL/);
    expect(up).not.toMatch(/NOT NULL|DEFAULT/i);
    expect(await run(m, 'down')).toMatch(/DROP COLUMN IF EXISTS "stale_bill_reminded_on"/);
  });

  it('BackupScheduled adds a boolean with a constant default and a nullable timestamp; down drops only them', async () => {
    const m = all[3];
    const up = await run(m, 'up');
    expect(up).toMatch(/ADD COLUMN IF NOT EXISTS "scheduled" boolean NOT NULL DEFAULT false/);
    expect(up).toMatch(/ADD COLUMN IF NOT EXISTS "pruned_at" TIMESTAMPTZ NULL/);
    const down = await run(m, 'down');
    expect(down).toMatch(/DROP COLUMN IF EXISTS "pruned_at"/);
    expect(down).toMatch(/DROP COLUMN IF EXISTS "scheduled"/);
    expect(down).not.toMatch(/DROP TABLE/);
  });

  it('DividendRates creates one table with the guard trigger; down removes only it', async () => {
    const m = all[4];
    const up = await run(m, 'up');
    expect(up).toMatch(/CREATE TABLE IF NOT EXISTS "dividend_rates"/);
    expect(up).toMatch(/BEFORE INSERT OR UPDATE OR DELETE ON "dividend_rates"/);
    expect(up).toMatch(/DROP TRIGGER IF EXISTS "trg_dividend_rates_guard"/); // re-runnable
    const down = await run(m, 'down');
    expect(down).toMatch(/DROP TABLE IF EXISTS "dividend_rates"/);
    expect(down).not.toMatch(/\borders\b|\busers\b|system_settings/);
  });

  it('DividendSlots creates one table with the append-only trigger; down removes only it', async () => {
    const m = all[5];
    const up = await run(m, 'up');
    expect(up).toMatch(/CREATE TABLE IF NOT EXISTS "dividend_slot_entries"/);
    expect(up).toMatch(/BEFORE UPDATE OR DELETE ON "dividend_slot_entries"/);
    const down = await run(m, 'down');
    expect(down).toMatch(/DROP TABLE IF EXISTS "dividend_slot_entries"/);
    expect(down).not.toMatch(/\borders\b|\busers\b|system_settings/);
  });

  it('AppendOnlyTruncateGuard adds statement-level BEFORE TRUNCATE triggers to the three append-only tables; down removes only them', async () => {
    const m = all[6];
    const up = await run(m, 'up');
    for (const t of ['system_settings_history', 'dividend_rates', 'dividend_slot_entries']) {
      expect(up).toMatch(new RegExp(`CREATE TRIGGER "trg_${t}_no_truncate"\\s+BEFORE TRUNCATE ON "${t}"\\s+FOR EACH STATEMENT`));
      expect(up).toMatch(new RegExp(`DROP TRIGGER IF EXISTS "trg_${t}_no_truncate"`));
    }
    const down = await run(m, 'down');
    expect(down).toMatch(/DROP FUNCTION IF EXISTS append_only_truncate_guard\(\)/);
    expect(down).not.toMatch(/DROP TABLE/);
  });

  it('PaymentReuploadedAt adds one nullable timestamptz column to orders without a default; down drops only it', async () => {
    const m = all[7];
    const up = await run(m, 'up');
    expect(up).toMatch(/ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "payment_reuploaded_at" TIMESTAMPTZ NULL/);
    expect(up).not.toMatch(/NOT NULL|DEFAULT/i);
    expect(await run(m, 'down')).toMatch(/DROP COLUMN IF EXISTS "payment_reuploaded_at"/);
  });
});
