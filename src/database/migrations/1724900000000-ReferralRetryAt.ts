import { MigrationInterface, QueryRunner } from 'typeorm';

/** When the hourly referral retry last failed on an order, so orders that keep failing go to the back of the queue. */
export class ReferralRetryAt1724900000000 implements MigrationInterface {
  name = 'ReferralRetryAt1724900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasColumn('orders', 'referral_retry_at')) return;
    await queryRunner.query(`ALTER TABLE "orders" ADD COLUMN "referral_retry_at" timestamptz`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "referral_retry_at"`);
  }
}
