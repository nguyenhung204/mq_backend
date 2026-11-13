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
