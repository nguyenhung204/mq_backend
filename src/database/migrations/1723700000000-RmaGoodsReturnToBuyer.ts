import { MigrationInterface, QueryRunner } from 'typeorm';

export class RmaGoodsReturnToBuyer1723700000000 implements MigrationInterface {
  name = 'RmaGoodsReturnToBuyer1723700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE rma_requests
        ADD COLUMN IF NOT EXISTS goods_return_tracking_code varchar(120) NULL,
        ADD COLUMN IF NOT EXISTS goods_return_carrier varchar(120) NULL,
        ADD COLUMN IF NOT EXISTS goods_return_shipped_at timestamptz NULL,
        ADD COLUMN IF NOT EXISTS goods_return_confirmed_at timestamptz NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE rma_requests
        DROP COLUMN IF EXISTS goods_return_confirmed_at,
        DROP COLUMN IF EXISTS goods_return_shipped_at,
        DROP COLUMN IF EXISTS goods_return_carrier,
        DROP COLUMN IF EXISTS goods_return_tracking_code
    `);
  }
}
