import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Baseline incremental for commission acceptance gates:
 * joining marker, loyalty period lock, settlement batch, global fund settlements,
 * and fix global fund tiers 8/9.
 */
export class CommissionAcceptanceGates1723200000000 implements MigrationInterface {
  name = 'CommissionAcceptanceGates1723200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Empty/local DBs may not have baseline tables yet (sync runs after migrationsRun).
    if (await queryRunner.getTable('users')) {
      await queryRunner.query(`
        ALTER TABLE "users"
          ADD COLUMN IF NOT EXISTS "last_loyalty_qualified_month" varchar(7) NULL
      `);
      await queryRunner.query(`
        ALTER TABLE "users"
          ADD COLUMN IF NOT EXISTS "joining_order_id" uuid NULL
      `);
      await queryRunner.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS "UQ_users_joining_order_id"
          ON "users" ("joining_order_id")
          WHERE "joining_order_id" IS NOT NULL
      `);
    }

    if (await queryRunner.getTable('orders')) {
      await queryRunner.query(`
        ALTER TABLE "orders"
          ADD COLUMN IF NOT EXISTS "is_joining" boolean NOT NULL DEFAULT false
      `);
    }

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "settlement_batches" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "period_year_month" varchar(7) NOT NULL,
        "policy_key" varchar(64) NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'RUNNING',
        "locked_at" TIMESTAMPTZ NULL,
        "meta" text NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_settlement_batches_period_policy"
          UNIQUE ("period_year_month", "policy_key")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "global_fund_settlements" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "period_year_month" varchar(7) NOT NULL,
        "tier" int NOT NULL,
        "status" varchar(16) NOT NULL,
        "pool_amount" numeric(14,2) NOT NULL,
        "paid_total" numeric(14,2) NOT NULL DEFAULT 0,
        "eligible_count" int NOT NULL DEFAULT 0,
        "reason" varchar(200) NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_global_fund_settlements_period_tier"
          UNIQUE ("period_year_month", "tier")
      )
    `);

    if (await queryRunner.getTable('mlm_rank_configs')) {
      await queryRunner.query(`
        UPDATE "mlm_rank_configs" SET "global_fund_tier" = 8 WHERE "rank" = 8
      `);
      await queryRunner.query(`
        UPDATE "mlm_rank_configs" SET "global_fund_tier" = 9 WHERE "rank" = 9
      `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "global_fund_settlements"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "settlement_batches"`);
    await queryRunner.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "is_joining"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_users_joining_order_id"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "joining_order_id"`);
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "last_loyalty_qualified_month"`,
    );
    await queryRunner.query(`
      UPDATE "mlm_rank_configs" SET "global_fund_tier" = 7 WHERE "rank" IN (8, 9)
    `);
  }
}
