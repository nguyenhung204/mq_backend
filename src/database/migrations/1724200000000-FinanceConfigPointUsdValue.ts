import { MigrationInterface, QueryRunner } from 'typeorm';

export class FinanceConfigPointUsdValue1724200000000
  implements MigrationInterface
{
  name = 'FinanceConfigPointUsdValue1724200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "finance_configs"
      ADD COLUMN IF NOT EXISTS "point_usd_value" NUMERIC(18,8) NOT NULL DEFAULT 0.99999
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "finance_configs"
      DROP COLUMN IF EXISTS "point_usd_value"
    `);
  }
}
