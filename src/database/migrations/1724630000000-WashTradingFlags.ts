import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * N3: wash-trading review flags (flags only, no blocking). New table;
 * additive and idempotent. One flag per (order, rule).
 */
export class WashTradingFlags1724630000000 implements MigrationInterface {
  name = 'WashTradingFlags1724630000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "wash_trading_flags" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "order_id" uuid NOT NULL,
        "buyer_id" uuid NOT NULL,
        "shop_id" uuid NOT NULL,
        "seller_id" uuid NOT NULL,
        "rule" varchar(40) NOT NULL,
        "details" jsonb NOT NULL DEFAULT '{}',
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_wash_trading_flags" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_wash_trading_flags_order_rule" ON "wash_trading_flags" ("order_id", "rule")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_wash_trading_flags_created" ON "wash_trading_flags" ("created_at")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "wash_trading_flags"`);
  }
}
