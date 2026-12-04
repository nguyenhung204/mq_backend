import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * MQ-07 (owner decision 2026-12-03): older product prices with cents are cut to whole TWD, so new orders store the
 * number the buyer sees. The old price of every changed SKU is kept in `mq07_price_backup` (`down` restores it).
 * Orders already placed are not touched. A price below 1 is left alone (cutting it would make the item free).
 */
export class WholeProductPrices1724850000000 implements MigrationInterface {
  name = 'WholeProductPrices1724850000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF to_regclass('inventory_variants') IS NULL THEN
          RAISE NOTICE 'inventory_variants does not exist; skipping';
        ELSE
          CREATE TABLE IF NOT EXISTS "mq07_price_backup" AS
            SELECT "id" AS "variant_id", "selling_price" AS "old_price" FROM "inventory_variants" WITH NO DATA;
          INSERT INTO "mq07_price_backup" ("variant_id", "old_price")
            SELECT "id", "selling_price" FROM "inventory_variants"
            WHERE "selling_price" >= 1 AND "selling_price" <> trunc("selling_price");
          UPDATE "inventory_variants" SET "selling_price" = trunc("selling_price")
            WHERE "selling_price" >= 1 AND "selling_price" <> trunc("selling_price");
        END IF;
      END
      $$;
    `);
  }

  /** Restores only the SKUs whose price is still the cut one (a seller's later price is kept). */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF to_regclass('mq07_price_backup') IS NOT NULL THEN
          UPDATE "inventory_variants" v SET "selling_price" = b."old_price"
            FROM "mq07_price_backup" b
            WHERE v."id" = b."variant_id" AND v."selling_price" = trunc(b."old_price");
          DROP TABLE "mq07_price_backup";
        END IF;
      END
      $$;
    `);
  }
}
