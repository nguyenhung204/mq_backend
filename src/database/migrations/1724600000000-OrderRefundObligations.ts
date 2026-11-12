import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * M9: cancelling a PAID / CONFIRMED / PACKED order leaves the buyer's
 * off-platform payment un-refunded. This table records that obligation (one
 * row per order, enforced by a unique index) so staff/seller can follow up.
 * No wallet movement is tied to it.
 *
 * Additive and idempotent: new table only, IF NOT EXISTS everywhere.
 */
export class OrderRefundObligations1724600000000 implements MigrationInterface {
  name = 'OrderRefundObligations1724600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "order_refund_obligations" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "order_id" uuid NOT NULL,
        "amount" numeric(14,2) NOT NULL,
        "currency" varchar(8) NOT NULL,
        "reason" text NOT NULL,
        "created_by" uuid NULL,
        "status" varchar(16) NOT NULL DEFAULT 'OPEN',
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_order_refund_obligations" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_order_refund_obligations_order_id" ON "order_refund_obligations" ("order_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_order_refund_obligations_status" ON "order_refund_obligations" ("status", "created_at")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "order_refund_obligations"`);
  }
}
