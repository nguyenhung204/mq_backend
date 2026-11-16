import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * R5 review round 2: the stale-bill clock must restart on a buyer re-upload after ANY
 * rejection (seller or admin/CS). `payment_reuploaded_at` is stamped by the upload when
 * the order carried a rejection. One nullable column, additive, idempotent, no default.
 */
export class PaymentReuploadedAt1724770000000 implements MigrationInterface {
  name = 'PaymentReuploadedAt1724770000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "payment_reuploaded_at" TIMESTAMPTZ NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "payment_reuploaded_at"`);
  }
}
