import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * R5: one nullable date column recording the last day (Asia/Taipei) the seller
 * got the "payment proof still waiting" reminder, so the daily job is
 * idempotent per order per day. Additive, idempotent, no default (metadata-only
 * change on a large table).
 */
export class StaleBillReminder1724720000000 implements MigrationInterface {
  name = 'StaleBillReminder1724720000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "stale_bill_reminded_on" date NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "stale_bill_reminded_on"`);
  }
}
