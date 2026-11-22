import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { randomUUID } from 'crypto';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { OrderRefundCommissionState1724790000000 } from '../../database/migrations/1724790000000-OrderRefundCommissionState';
import { Order } from '../orders/entities/order.entity';
import { CommissionLedger } from './entities/commission-ledger.entity';

/** Migration 1724790000000 on real Postgres: idempotent, append-only snapshot table, ledger index, clean down. */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('commission_base_orders migration (append-only, index)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  const migration = new OrderRefundCommissionState1724790000000();

  beforeAll(async () => {
    // orders / commission_ledger come from the entities; the snapshot table, triggers and index from the migration
    ds = await openScratchDb('t_base_mig', { entities: [Order, CommissionLedger], synchronize: true });
    const qr = ds.createQueryRunner();
    await migration.up(qr);
    await migration.up(qr); // idempotent
    await qr.release();
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_base_mig');
  });

  const insert = () =>
    ds.query(
      `INSERT INTO commission_base_orders (run_id, order_id, period_kind, period_key, subtotal_cents) VALUES ($1, $2, 'MONTH', '2026-11', 100)`,
      [randomUUID(), randomUUID()],
    );

  it('rows can be inserted but never updated, deleted or truncated', async () => {
    await insert();
    await expect(ds.query(`UPDATE commission_base_orders SET subtotal_cents = 1`)).rejects.toThrow(/append-only/);
    await expect(ds.query(`DELETE FROM commission_base_orders`)).rejects.toThrow(/append-only/);
    await expect(ds.query(`TRUNCATE commission_base_orders`)).rejects.toThrow(/append-only/);
    expect(await ds.query('SELECT 1 FROM commission_base_orders')).toHaveLength(1);
  });

  it('the ledger has the expression index on meta->>baseRunId (partial) used by the candidate lookup', async () => {
    const idx = await ds.query(`SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_commission_ledger_base_run' AND schemaname = current_schema()`);
    expect(idx).toHaveLength(1);
    expect(idx[0].indexdef).toMatch(/baseRunId/);
    await ds.query('SET enable_seqscan = off');
    const plan = await ds.query(`EXPLAIN SELECT id FROM commission_ledger c WHERE c.meta->>'baseRunId' = '00000000-0000-4000-8000-000000000001'`);
    expect(plan.map((r: any) => r['QUERY PLAN']).join('\n')).toMatch(/idx_commission_ledger_base_run/);
  });

  it('down removes only its own objects and can be re-applied', async () => {
    const qr = ds.createQueryRunner();
    await migration.down(qr);
    await expect(ds.query('SELECT 1 FROM commission_base_orders')).rejects.toThrow();
    await ds.query('SELECT 1 FROM orders LIMIT 1');
    await migration.up(qr);
    await ds.query('SELECT 1 FROM commission_base_orders');
    await qr.release();
  });
});
