import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * S3: record the refund amount owed on an RMA (record only, no wallet
 * movement). Additive and idempotent: two nullable columns.
 */
export class RmaRefundAmount1724620000000 implements MigrationInterface {
  name = 'RmaRefundAmount1724620000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "rma_requests" ADD COLUMN IF NOT EXISTS "refund_amount" numeric(14,2) NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "rma_requests" ADD COLUMN IF NOT EXISTS "refund_currency" varchar(8) NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "rma_requests" DROP COLUMN IF EXISTS "refund_currency"`,
    );
    await queryRunner.query(
      `ALTER TABLE "rma_requests" DROP COLUMN IF EXISTS "refund_amount"`,
    );
  }
}
