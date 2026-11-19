import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * C1-1 (TEAM / GLOBAL reversal): two additive columns on orders.
 *  - sales_eligible_before_refund_at: copy of sales_eligible_at taken when a FULL refund clears it,
 *    so the month / quarter the order was counted in can still be found afterwards. NULL = unknown
 *    (every order refunded before this migration): such orders are never attributed to TEAM / GLOBAL rows.
 *  - commission_refund_applied_cents: refunded cents (of the order total) whose commission reversal
 *    has been fully applied; the hourly sweep picks up orders whose refunded cents are above it.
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
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "commission_refund_applied_cents"`);
    await queryRunner.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "sales_eligible_before_refund_at"`);
  }
}
