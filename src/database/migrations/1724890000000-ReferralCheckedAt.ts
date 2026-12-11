import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BUG-002: remember that the referral of an order was handled, so one that failed can be tried again. Orders that are
 * already eligible are marked as handled: nothing is paid retroactively by deploying this.
 */
export class ReferralCheckedAt1724890000000 implements MigrationInterface {
  name = 'ReferralCheckedAt1724890000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasColumn('orders', 'referral_checked_at')) return;
    await queryRunner.query(`ALTER TABLE "orders" ADD COLUMN "referral_checked_at" timestamptz`);
    await queryRunner.query(`UPDATE "orders" SET "referral_checked_at" = now() WHERE "sales_eligible_at" IS NOT NULL`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "referral_checked_at"`);
  }
}
