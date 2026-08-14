import { MigrationInterface, QueryRunner } from 'typeorm';

export class OrderPaymentDispute1724100000000 implements MigrationInterface {
  name = 'OrderPaymentDispute1724100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "orders"
      ADD COLUMN IF NOT EXISTS "payment_first_proof_at" TIMESTAMPTZ NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "orders"
      ADD COLUMN IF NOT EXISTS "payment_reject_count" INT NOT NULL DEFAULT 0
    `);
    await queryRunner.query(`
      ALTER TABLE "orders"
      ADD COLUMN IF NOT EXISTS "payment_dispute_reason" VARCHAR(500) NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "orders"
      ADD COLUMN IF NOT EXISTS "payment_proof_history" JSONB NOT NULL DEFAULT '[]'::jsonb
    `);

    await queryRunner.query(`
      UPDATE "orders"
      SET "payment_first_proof_at" = "payment_proof_uploaded_at"
      WHERE "payment_proof_url" IS NOT NULL
        AND "payment_first_proof_at" IS NULL
        AND "payment_proof_uploaded_at" IS NOT NULL
    `);

    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_orders_pending_proof_review"`,
    );
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_orders_pending_proof_review"
      ON "orders" ("status", "payment_first_proof_at")
      WHERE "status" = 'PENDING'
        AND "payment_proof_url" IS NOT NULL
        AND "payment_escalated_at" IS NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_orders_pending_proof_review"`,
    );
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_orders_pending_proof_review"
      ON "orders" ("status", "payment_proof_uploaded_at")
      WHERE "status" = 'PENDING'
        AND "payment_proof_url" IS NOT NULL
        AND "payment_escalated_at" IS NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "orders"
      DROP COLUMN IF EXISTS "payment_proof_history",
      DROP COLUMN IF EXISTS "payment_dispute_reason",
      DROP COLUMN IF EXISTS "payment_reject_count",
      DROP COLUMN IF EXISTS "payment_first_proof_at"
    `);
  }
}
