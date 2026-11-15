import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * CR 11/11 R2b: dividend (加盟主分紅) rate history. One new table, additive and
 * idempotent. Rows are immutable (trigger rejects UPDATE/DELETE) and a new row
 * can never carry an effective date in the past (GMT+8), enforced here and not
 * only in the service. No row = the implicit default (10%).
 */
export class DividendRates1724740000000 implements MigrationInterface {
  name = 'DividendRates1724740000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "dividend_rates" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "seq" bigserial NOT NULL,
        "rate_bps" integer NOT NULL,
        "effective_date" date NOT NULL,
        "reason" text NOT NULL,
        "created_by" uuid,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_dividend_rates" PRIMARY KEY ("id"),
        CONSTRAINT "ck_dividend_rates_bps" CHECK ("rate_bps" BETWEEN 0 AND 10000)
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_dividend_rates_seq" ON "dividend_rates" ("seq")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_dividend_rates_effective" ON "dividend_rates" ("effective_date", "seq")`,
    );
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION dividend_rates_guard() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'INSERT' THEN
          IF NEW.effective_date < (now() AT TIME ZONE 'Asia/Taipei')::date THEN
            RAISE EXCEPTION 'dividend rate effective date is in the past (Asia/Taipei)';
          END IF;
          RETURN NEW;
        END IF;
        RAISE EXCEPTION 'dividend_rates is append-only';
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(`DROP TRIGGER IF EXISTS "trg_dividend_rates_guard" ON "dividend_rates"`);
    await queryRunner.query(`
      CREATE TRIGGER "trg_dividend_rates_guard"
      BEFORE INSERT OR UPDATE OR DELETE ON "dividend_rates"
      FOR EACH ROW EXECUTE FUNCTION dividend_rates_guard()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TRIGGER IF EXISTS "trg_dividend_rates_guard" ON "dividend_rates"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "dividend_rates"`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS dividend_rates_guard()`);
  }
}
