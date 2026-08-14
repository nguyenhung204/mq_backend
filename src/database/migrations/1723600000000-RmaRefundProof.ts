import { MigrationInterface, QueryRunner } from 'typeorm';

export class RmaRefundProof1723600000000 implements MigrationInterface {
  name = 'RmaRefundProof1723600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE rma_requests
        ADD COLUMN IF NOT EXISTS refund_proof_url varchar(500) NULL,
        ADD COLUMN IF NOT EXISTS refund_proof_uploaded_at timestamptz NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE rma_requests
        DROP COLUMN IF EXISTS refund_proof_uploaded_at,
        DROP COLUMN IF EXISTS refund_proof_url
    `);
  }
}
