import { MigrationInterface, QueryRunner } from 'typeorm';

export class RmaGoodsReturnIssue1723800000000 implements MigrationInterface {
  name = 'RmaGoodsReturnIssue1723800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE rma_requests
        ADD COLUMN IF NOT EXISTS goods_return_issue_note varchar(500) NULL,
        ADD COLUMN IF NOT EXISTS goods_return_issue_at timestamptz NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE rma_requests
        DROP COLUMN IF EXISTS goods_return_issue_at,
        DROP COLUMN IF EXISTS goods_return_issue_note
    `);
  }
}
