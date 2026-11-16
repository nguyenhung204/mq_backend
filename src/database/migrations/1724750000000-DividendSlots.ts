import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * CR 11/11 R2c: dividend slot allocations per root account. One new table,
 * additive and idempotent. Append-only: a change is a new version row (trigger
 * rejects UPDATE/DELETE). A transfer is two rows (TRANSFER_OUT / TRANSFER_IN)
 * sharing `transfer_id`, written in one transaction. The count for a quarter is
 * the latest version with quarter <= that quarter (see dividend-slots.ts).
 */
export class DividendSlots1724750000000 implements MigrationInterface {
  name = 'DividendSlots1724750000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "dividend_slot_entries" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "seq" bigserial NOT NULL,
        "user_id" uuid NOT NULL,
        "quarter" varchar(6) NOT NULL,
        "slots" integer NOT NULL,
        "expires_at" TIMESTAMPTZ NULL,
        "kind" varchar(16) NOT NULL,
        "transfer_id" uuid NULL,
        "counterparty_user_id" uuid NULL,
        "reason" text NOT NULL,
        "created_by" uuid NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_dividend_slot_entries" PRIMARY KEY ("id"),
        CONSTRAINT "ck_dividend_slot_entries_slots" CHECK ("slots" >= 0),
        CONSTRAINT "ck_dividend_slot_entries_quarter" CHECK ("quarter" ~ '^[0-9]{4}Q[1-4]$'),
        CONSTRAINT "ck_dividend_slot_entries_kind" CHECK ("kind" IN ('SET', 'TRANSFER_OUT', 'TRANSFER_IN')),
        CONSTRAINT "ck_dividend_slot_entries_transfer" CHECK (
          ("kind" = 'SET' AND "transfer_id" IS NULL AND "counterparty_user_id" IS NULL)
          OR ("kind" <> 'SET' AND "transfer_id" IS NOT NULL AND "counterparty_user_id" IS NOT NULL)
        )
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_dividend_slot_entries_seq" ON "dividend_slot_entries" ("seq")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_dividend_slot_entries_user_quarter" ON "dividend_slot_entries" ("user_id", "quarter", "seq")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_dividend_slot_entries_transfer" ON "dividend_slot_entries" ("transfer_id")`,
    );
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION dividend_slot_entries_append_only() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'dividend_slot_entries is append-only';
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_dividend_slot_entries_append_only" ON "dividend_slot_entries"`,
    );
    await queryRunner.query(`
      CREATE TRIGGER "trg_dividend_slot_entries_append_only"
      BEFORE UPDATE OR DELETE ON "dividend_slot_entries"
      FOR EACH ROW EXECUTE FUNCTION dividend_slot_entries_append_only()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_dividend_slot_entries_append_only" ON "dividend_slot_entries"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "dividend_slot_entries"`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS dividend_slot_entries_append_only()`);
  }
}
