import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddProductCountryCodes1723000000000
  implements MigrationInterface
{
  public async up(queryRunner: QueryRunner): Promise<void> {
    // Empty/local DBs may not have baseline tables yet (sync runs after migrationsRun).
    const products = await queryRunner.getTable('products');
    if (!products) {
      return;
    }

    // Add country_codes array column to products table
    await queryRunner.query(`
      ALTER TABLE products
        ADD COLUMN IF NOT EXISTS country_codes VARCHAR(2)[] NOT NULL DEFAULT ARRAY['VN']::VARCHAR(2)[];
    `);

    // GIN index for efficient ANY() lookups
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_products_country_codes
        ON products USING GIN (country_codes);
    `);

    // Backfill existing products: inherit the shop's country_code
    const shops = await queryRunner.getTable('shops');
    if (!shops) {
      return;
    }
    await queryRunner.query(`
      UPDATE products p
      SET country_codes = ARRAY[s.country_code]
      FROM shops s
      WHERE p.shop_id = s.id
        AND p.country_codes = ARRAY['VN']::VARCHAR(2)[]
        AND s.country_code <> 'VN';
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS idx_products_country_codes;
    `);
    await queryRunner.query(`
      ALTER TABLE products DROP COLUMN IF EXISTS country_codes;
    `);
  }
}
