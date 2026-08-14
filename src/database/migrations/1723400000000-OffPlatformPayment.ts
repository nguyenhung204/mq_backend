import { MigrationInterface, QueryRunner } from 'typeorm';

export class OffPlatformPayment1723400000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    const orders = await queryRunner.getTable('orders');
    if (orders) {
      await queryRunner.query(`
        ALTER TABLE orders
          ADD COLUMN IF NOT EXISTS payment_proof_url VARCHAR(2048) NULL,
          ADD COLUMN IF NOT EXISTS payment_proof_uploaded_at TIMESTAMPTZ NULL,
          ADD COLUMN IF NOT EXISTS payment_rejected_reason VARCHAR(500) NULL,
          ADD COLUMN IF NOT EXISTS payment_escalated_at TIMESTAMPTZ NULL;
      `);
      await queryRunner.query(`
        CREATE INDEX IF NOT EXISTS idx_orders_pending_no_proof
          ON orders (status, created_at)
          WHERE status = 'PENDING' AND payment_proof_url IS NULL;
      `);
      await queryRunner.query(`
        CREATE INDEX IF NOT EXISTS idx_orders_pending_proof_review
          ON orders (status, payment_proof_uploaded_at)
          WHERE status = 'PENDING'
            AND payment_proof_url IS NOT NULL
            AND payment_escalated_at IS NULL;
      `);
    }

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS commission_period_marks (
        year_month VARCHAR(7) PRIMARY KEY,
        marked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        marked_by UUID NOT NULL,
        note VARCHAR(500) NULL
      );
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS platform_fee_period_marks (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        shop_id UUID NOT NULL,
        year_month VARCHAR(7) NOT NULL,
        marked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        marked_by UUID NOT NULL,
        note VARCHAR(500) NULL,
        UNIQUE (shop_id, year_month)
      );
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_platform_fee_period_marks_shop
        ON platform_fee_period_marks (shop_id, year_month);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS idx_platform_fee_period_marks_shop;`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS platform_fee_period_marks;`);
    await queryRunner.query(`DROP TABLE IF EXISTS commission_period_marks;`);

    const orders = await queryRunner.getTable('orders');
    if (orders) {
      await queryRunner.query(
        `DROP INDEX IF EXISTS idx_orders_pending_proof_review;`,
      );
      await queryRunner.query(
        `DROP INDEX IF EXISTS idx_orders_pending_no_proof;`,
      );
      await queryRunner.query(`
        ALTER TABLE orders
          DROP COLUMN IF EXISTS payment_escalated_at,
          DROP COLUMN IF EXISTS payment_rejected_reason,
          DROP COLUMN IF EXISTS payment_proof_uploaded_at,
          DROP COLUMN IF EXISTS payment_proof_url;
      `);
    }
  }
}
