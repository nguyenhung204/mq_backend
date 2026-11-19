import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * C1-1 (TEAM / GLOBAL reversal): two additive columns on orders.
 *  - sales_eligible_before_refund_at: copy of sales_eligible_at taken when a FULL refund clears it,
 *    so the month / quarter the order was counted in can still be found afterwards. NULL = unknown
 *    (every order refunded before this migration): such orders are never attributed to TEAM / GLOBAL rows.
 *  - commission_refund_applied_cents: refunded cents (of the order total) whose commission reversal
 *    has been fully applied; the hourly sweep picks up orders whose refunded cents are above it.
 *  - commission_refund_attempt_at: when the hourly sweep last tried the order (NULL = never / re-queued); the sweep
 *    takes the least recently tried orders first so permanently parked orders cannot starve the rest.
 *  - commission_base_orders: the exact set of orders (with subtotal) the monthly TEAM job and the quarterly GLOBAL job counted
 *    in ONE base read (run_id, stored in meta.baseRunId of every row of that run). "Was order O counted in row R" is a lookup
 *    here, never an inference from clocks. Bookkeeping only: no commission formula reads it.
 * Nullable / constant default only (metadata-only in Postgres 11+), idempotent, no data is rewritten.
 */
export class OrderRefundCommissionState1724790000000 implements MigrationInterface {
  name = 'OrderRefundCommissionState1724790000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "sales_eligible_before_refund_at" TIMESTAMPTZ NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "commission_refund_applied_cents" bigint NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "commission_refund_attempt_at" TIMESTAMPTZ NULL`,
    );
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "commission_base_orders" (
        "run_id" uuid NOT NULL,
        "order_id" uuid NOT NULL,
        "period_kind" varchar(8) NOT NULL,
        "period_key" varchar(8) NOT NULL,
        "subtotal_cents" bigint NOT NULL,
        "taken_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_commission_base_orders" PRIMARY KEY ("run_id", "order_id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_commission_base_orders_order" ON "commission_base_orders" ("order_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "commission_base_orders"`);
    await queryRunner.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "commission_refund_attempt_at"`);
    await queryRunner.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "commission_refund_applied_cents"`);
    await queryRunner.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "sales_eligible_before_refund_at"`);
  }
}
