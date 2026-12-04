import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * MQ-01: orders typed in by an admin. `manual_completed_at` (NULL = a normal order) is the completion date the admin
 * entered and becomes `delivered_at`; `manual_recorded_at` is when such an order was actually marked DELIVERED, so
 * figures already closed or locked before that moment do not move.
 */
export class ManualOrders1724870000000 implements MigrationInterface {
  name = 'ManualOrders1724870000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE IF EXISTS "orders" ADD COLUMN IF NOT EXISTS "manual_completed_at" timestamptz`);
    await queryRunner.query(`ALTER TABLE IF EXISTS "orders" ADD COLUMN IF NOT EXISTS "manual_recorded_at" timestamptz`);
    await queryRunner.query(`ALTER TABLE IF EXISTS "orders" ADD COLUMN IF NOT EXISTS "manual_reason" varchar(500)`);
    await queryRunner.query(`ALTER TABLE IF EXISTS "orders" ADD COLUMN IF NOT EXISTS "manual_created_by" uuid`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const column of ['manual_completed_at', 'manual_recorded_at', 'manual_reason', 'manual_created_by']) {
      await queryRunner.query(`ALTER TABLE IF EXISTS "orders" DROP COLUMN IF EXISTS "${column}"`);
    }
  }
}
