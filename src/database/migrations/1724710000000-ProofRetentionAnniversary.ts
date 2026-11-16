import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * R7: payment proofs are kept 1 year from order completion, with notices 30 and
 * 15 days before the deletion day. Two new nullable stamp columns; the legacy
 * notice_30_at / notice_45_at stay for RMA files. Additive and idempotent.
 */
export class ProofRetentionAnniversary1724710000000 implements MigrationInterface {
  name = 'ProofRetentionAnniversary1724710000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "order_proof_files" ADD COLUMN IF NOT EXISTS "notice_before_30d_at" TIMESTAMPTZ NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "order_proof_files" ADD COLUMN IF NOT EXISTS "notice_before_15d_at" TIMESTAMPTZ NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "order_proof_files" DROP COLUMN IF EXISTS "notice_before_15d_at"`);
    await queryRunner.query(`ALTER TABLE "order_proof_files" DROP COLUMN IF EXISTS "notice_before_30d_at"`);
  }
}
