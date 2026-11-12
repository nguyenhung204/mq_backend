import { OrderRefundObligations1724600000000 } from './migrations/1724600000000-OrderRefundObligations';
import { StockLedgerSlipItemUnique1724610000000 } from './migrations/1724610000000-StockLedgerSlipItemUnique';

const run = async (
  m: { up: (q: never) => Promise<void>; down: (q: never) => Promise<void> },
  dir: 'up' | 'down',
) => {
  const sql: string[] = [];
  await m[dir]({ query: async (q: string) => void sql.push(q) } as never);
  return sql.join('\n');
};

describe('OrderRefundObligations migration (M9)', () => {
  const m = new OrderRefundObligations1724600000000();

  it('up is additive and idempotent, with one row per order', async () => {
    const sql = await run(m, 'up');
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS "order_refund_obligations"/);
    expect(sql).toMatch(/"amount" numeric\(14,2\) NOT NULL/);
    expect(sql).toMatch(/"status" varchar\(16\) NOT NULL DEFAULT 'OPEN'/);
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS "uq_order_refund_obligations_order_id" ON "order_refund_obligations" \("order_id"\)/,
    );
    expect(sql).not.toMatch(/\bALTER TABLE\b|\bDELETE\b|\bUPDATE\b/i);
  });

  it('down drops only the new table', async () => {
    expect(await run(m, 'down')).toMatch(
      /^DROP TABLE IF EXISTS "order_refund_obligations"$/,
    );
  });
});

describe('StockLedgerSlipItemUnique migration (P2)', () => {
  const m = new StockLedgerSlipItemUnique1724610000000();

  it('checks for duplicates first and skips with a NOTICE instead of failing', async () => {
    const sql = await run(m, 'up');
    const dup = sql.indexOf('HAVING count(*) > 1');
    const create = sql.indexOf('CREATE UNIQUE INDEX');
    expect(dup).toBeGreaterThan(-1);
    expect(create).toBeGreaterThan(dup);
    expect(sql).toMatch(/RAISE NOTICE 'stock_ledger has duplicate/);
  });

  it('is idempotent and never changes data', async () => {
    const sql = await run(m, 'up');
    expect(sql).toMatch(/indexname = 'uq_stock_ledger_slip_item_type'/);
    expect(sql).not.toMatch(/\bDELETE\b|\bUPDATE\b|\bDROP\b|\bTRUNCATE\b/i);
  });

  it('indexes (slip_item_id, type) so TRANSFER_OUT and TRANSFER_IN can coexist', async () => {
    expect(await run(m, 'up')).toMatch(/\("slip_item_id", "type"\)/);
  });

  it('M-10: index lookup is schema-scoped and NULL slip_item_id is not a duplicate', async () => {
    const sql = await run(m, 'up');
    expect(sql).toMatch(/schemaname = current_schema\(\)/);
    expect(sql).toMatch(/WHERE slip_item_id IS NOT NULL\s+GROUP BY slip_item_id, type/);
  });

  it('down drops only that index', async () => {
    expect(await run(m, 'down')).toMatch(
      /DROP INDEX IF EXISTS "uq_stock_ledger_slip_item_type"/,
    );
  });
});

describe('stock_ledger entity keeps the migration index (SL01)', () => {
  it('declares unique uq_stock_ledger_slip_item_type on (slipItemId, type)', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getMetadataArgsStorage } = require('typeorm');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('../modules/inventory/entities/stock-ledger.entity');
    const idx = getMetadataArgsStorage().indices.find(
      (i: { name?: string }) => i.name === 'uq_stock_ledger_slip_item_type',
    );
    expect(idx).toBeDefined();
    expect(idx.unique).toBe(true);
    expect(idx.columns).toEqual(['slipItemId', 'type']);
  });
});
