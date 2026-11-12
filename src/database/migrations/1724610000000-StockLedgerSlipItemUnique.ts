import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * P2: a slip item / transfer item must be applied to stock at most once.
 *
 * The index is (slip_item_id, type), not slip_item_id alone: a transfer item
 * legitimately has one TRANSFER_OUT row (approve) and one TRANSFER_IN row
 * (receive) sharing the same slip_item_id.
 *
 * NULL slip_item_id rows are not duplicates of each other (a unique index
 * allows many NULLs) and are excluded from the pre-check. The existing-index
 * check is limited to the current schema.
 *
 * Locking: CREATE UNIQUE INDEX (not CONCURRENTLY, which cannot run inside the
 * migration transaction) blocks writes to stock_ledger while it builds. Run
 * the deploy off-peak.
 *
 * Additive, no data change. If duplicates already exist the index is NOT
 * created (RAISE NOTICE) so the deploy does not fail and nothing is deleted;
 * the application guard (row lock + status re-check) protects regardless.
 * Review duplicates with:
 *   SELECT slip_item_id, type, count(*) FROM stock_ledger
 *   GROUP BY 1, 2 HAVING count(*) > 1;
 */
export class StockLedgerSlipItemUnique1724610000000
  implements MigrationInterface
{
  name = 'StockLedgerSlipItemUnique1724610000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF to_regclass('stock_ledger') IS NULL THEN
          RAISE NOTICE 'stock_ledger does not exist; skipping uq_stock_ledger_slip_item_type';
        ELSIF EXISTS (
          SELECT 1 FROM pg_indexes
          WHERE schemaname = current_schema()
            AND tablename = 'stock_ledger'
            AND indexname = 'uq_stock_ledger_slip_item_type'
        ) THEN
          RAISE NOTICE 'uq_stock_ledger_slip_item_type already exists';
        ELSIF EXISTS (
          SELECT 1 FROM stock_ledger
          WHERE slip_item_id IS NOT NULL
          GROUP BY slip_item_id, type
          HAVING count(*) > 1
        ) THEN
          RAISE NOTICE 'stock_ledger has duplicate (slip_item_id, type) rows; skipping uq_stock_ledger_slip_item_type. Resolve duplicates manually, then re-run the CREATE UNIQUE INDEX.';
        ELSE
          CREATE UNIQUE INDEX "uq_stock_ledger_slip_item_type"
            ON "stock_ledger" ("slip_item_id", "type");
        END IF;
      END
      $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_stock_ledger_slip_item_type"`,
    );
  }
}
