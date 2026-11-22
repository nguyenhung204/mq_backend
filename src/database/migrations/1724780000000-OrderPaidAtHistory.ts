import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * CR C1-9 (client Q16): history of SUPER_ADMIN edits of orders.paid_at. One new table,
 * additive and idempotent. Rows are immutable: a row trigger rejects UPDATE/DELETE and a
 * statement trigger rejects TRUNCATE. Nothing is seeded and nothing existing is altered.
 * The truncate guard function is the same one migration 1724760000000 creates (re-created
 * here with CREATE OR REPLACE so this migration does not depend on the run order); down
 * leaves it in place because that migration's triggers use it.
 */
export class OrderPaidAtHistory1724780000000 implements MigrationInterface {
  name = 'OrderPaidAtHistory1724780000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "order_paid_at_history" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "order_id" uuid NOT NULL,
        "changed_by" uuid NOT NULL,
        "changed_at" TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        "old_paid_at" TIMESTAMPTZ NOT NULL,
        "new_paid_at" TIMESTAMPTZ NOT NULL,
        "reason" text NOT NULL,
        CONSTRAINT "pk_order_paid_at_history" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_order_paid_at_history_order" ON "order_paid_at_history" ("order_id", "changed_at")`,
    );
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION order_paid_at_history_append_only() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'order_paid_at_history is append-only';
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_order_paid_at_history_append_only" ON "order_paid_at_history"`,
    );
    await queryRunner.query(`
      CREATE TRIGGER "trg_order_paid_at_history_append_only"
      BEFORE UPDATE OR DELETE ON "order_paid_at_history"
      FOR EACH ROW EXECUTE FUNCTION order_paid_at_history_append_only()
    `);
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION append_only_truncate_guard() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION '% is append-only: TRUNCATE is not allowed', TG_TABLE_NAME;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_order_paid_at_history_no_truncate" ON "order_paid_at_history"`,
    );
    await queryRunner.query(`
      CREATE TRIGGER "trg_order_paid_at_history_no_truncate"
      BEFORE TRUNCATE ON "order_paid_at_history"
      FOR EACH STATEMENT EXECUTE FUNCTION append_only_truncate_guard()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_order_paid_at_history_no_truncate" ON "order_paid_at_history"`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_order_paid_at_history_append_only" ON "order_paid_at_history"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "order_paid_at_history"`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS order_paid_at_history_append_only()`);
  }
}
