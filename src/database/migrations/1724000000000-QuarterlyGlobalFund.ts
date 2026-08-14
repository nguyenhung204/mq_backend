import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Quarterly GLOBAL fund tables + settlement metadata.
 * Keep period_year_month as varchar(7): both `YYYY-MM` and `YYYYQn` fit.
 * Do NOT alter its length — TYPEORM_SYNC=true drops/re-adds NOT NULL and fails on existing rows.
 */
export class QuarterlyGlobalFund1724000000000 implements MigrationInterface {
  name = 'QuarterlyGlobalFund1724000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "global_fund_settlements"
      ADD COLUMN IF NOT EXISTS "period_key" varchar(7) NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "global_fund_settlements"
      ADD COLUMN IF NOT EXISTS "period_start" TIMESTAMPTZ NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "global_fund_settlements"
      ADD COLUMN IF NOT EXISTS "period_end" TIMESTAMPTZ NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "global_fund_settlements"
      ADD COLUMN IF NOT EXISTS "gmv_twd" numeric(14,2) NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "global_fund_settlements"
      ADD COLUMN IF NOT EXISTS "fx_as_of" TIMESTAMPTZ NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_global_fund_settlements_period_key"
      ON "global_fund_settlements" ("period_key")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "quarterly_rank_snapshots" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "period_key" varchar(7) NOT NULL,
        "user_id" uuid NOT NULL,
        "mlm_rank" smallint NOT NULL,
        "account_status" varchar(20) NOT NULL,
        "captured_at" TIMESTAMPTZ NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "PK_quarterly_rank_snapshots" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_quarterly_rank_snapshots_period_user"
          UNIQUE ("period_key", "user_id")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_quarterly_rank_snapshots_period_key"
      ON "quarterly_rank_snapshots" ("period_key")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "quarterly_fx_locks" (
        "period_key" varchar(7) NOT NULL,
        "fx_date" TIMESTAMPTZ NOT NULL,
        "as_of" TIMESTAMPTZ NOT NULL,
        "source" varchar(32) NOT NULL,
        "rates" jsonb NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "PK_quarterly_fx_locks" PRIMARY KEY ("period_key")
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "quarterly_fx_locks"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "quarterly_rank_snapshots"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_global_fund_settlements_period_key"`,
    );
    await queryRunner.query(`
      ALTER TABLE "global_fund_settlements"
      DROP COLUMN IF EXISTS "fx_as_of"
    `);
    await queryRunner.query(`
      ALTER TABLE "global_fund_settlements"
      DROP COLUMN IF EXISTS "gmv_twd"
    `);
    await queryRunner.query(`
      ALTER TABLE "global_fund_settlements"
      DROP COLUMN IF EXISTS "period_end"
    `);
    await queryRunner.query(`
      ALTER TABLE "global_fund_settlements"
      DROP COLUMN IF EXISTS "period_start"
    `);
    await queryRunner.query(`
      ALTER TABLE "global_fund_settlements"
      DROP COLUMN IF EXISTS "period_key"
    `);
  }
}
