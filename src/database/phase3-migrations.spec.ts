import { WashTradingFlags1724630000000 } from './migrations/1724630000000-WashTradingFlags';
import { RmaRefundAmount1724620000000 } from './migrations/1724620000000-RmaRefundAmount';

const run = async (
  m: { up: (q: never) => Promise<void>; down: (q: never) => Promise<void> },
  dir: 'up' | 'down',
) => {
  const sql: string[] = [];
  await m[dir]({ query: async (q: string) => void sql.push(q) } as never);
  return sql.join('\n');
};

describe('RmaRefundAmount migration (S3)', () => {
  const m = new RmaRefundAmount1724620000000();

  it('up adds two nullable columns idempotently and nothing else', async () => {
    const sql = await run(m, 'up');
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS "refund_amount" numeric\(14,2\) NULL/);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS "refund_currency" varchar\(8\) NULL/);
    expect(sql).not.toMatch(/\bDELETE\b|\bUPDATE\b|\bDROP\b|\bTRUNCATE\b|\bNOT NULL\b/i);
  });

  it('down drops only the new columns', async () => {
    const sql = await run(m, 'down');
    expect(sql).toMatch(/DROP COLUMN IF EXISTS "refund_currency"/);
    expect(sql).toMatch(/DROP COLUMN IF EXISTS "refund_amount"/);
    expect(sql).not.toMatch(/DROP TABLE/);
  });
});

describe('WashTradingFlags migration (N3)', () => {
  const m = new WashTradingFlags1724630000000();

  it('up creates only a new table with a unique (order_id, rule) index, idempotently', async () => {
    const sql = await run(m, 'up');
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS "wash_trading_flags"/);
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS "uq_wash_trading_flags_order_rule" ON "wash_trading_flags" \("order_id", "rule"\)/,
    );
    expect(sql).not.toMatch(/\bALTER TABLE\b|\bDELETE\b|\bUPDATE\b|\bDROP\b/i);
  });

  it('down drops only the new table', async () => {
    expect(await run(m, 'down')).toMatch(/^DROP TABLE IF EXISTS "wash_trading_flags"$/);
  });
});
