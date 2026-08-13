import { MigrationInterface, QueryRunner } from 'typeorm';

export class OrderSalesEligibleAt1723900000000 implements MigrationInterface {
  name = 'OrderSalesEligibleAt1723900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "orders"
      ADD COLUMN IF NOT EXISTS "sales_eligible_at" TIMESTAMPTZ NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_orders_sales_eligible_at"
      ON "orders" ("sales_eligible_at")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_orders_sales_eligible_at"`);
    await queryRunner.query(`
      ALTER TABLE "orders" DROP COLUMN IF EXISTS "sales_eligible_at"
    `);
  }
}
