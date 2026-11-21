import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * CR C3a (client Q13 / D2): country regions. The platform runs four regions (TW, VN, MY, SG); a user picks the
 * region he is in, an order is stamped with the region it was placed in and that never changes.
 *
 *  - regions: catalog (code, name, iana_tz, enabled), seeded with the four launch rows (adding a region = inserting a row).
 *  - users.region_code: the region the user has CHOSEN now (NOT NULL, FK, default TW).
 *  - orders.region_code: stamped at checkout (NOT NULL, FK). Existing rows are backfilled TW, then the DEFAULT is dropped
 *    on purpose: an order-creation path that forgets the region fails loudly in the database (INV-G8). A trigger
 *    rejects any UPDATE that changes it (INV-G2).
 *  - quarterly_rank_snapshots.region_code: the user's region when the snapshot was taken (written only, not used to pay yet).
 *
 * Also robust on a database the ENTITY SYNC touched first (TYPEORM_SYNC / specs): the table may already exist with a
 * TypeORM-named primary key and no CHECK, so the PK name, the CHECK, the FKs and the index are each (re)created when
 * missing. `src/database/region-sync-guard.ts` re-applies this after a sync (the sync drops the FKs: entities carry no relation).
 *
 * NOTE (not deployed yet, edited in place): a dev database that already ran an EARLIER version of this migration must
 * revert and re-run it (or be recreated). Additive and idempotent: IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS
 * + CREATE / a pg_constraint check before each FK. A migration must not import application code: the seed is literal SQL.
 */
export class CountryRegions1724810000000 implements MigrationInterface {
  name = 'CountryRegions1724810000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "regions" (
        "code" varchar(8) NOT NULL,
        "name" varchar(64) NOT NULL,
        "iana_tz" varchar(64) NOT NULL,
        "enabled" boolean NOT NULL DEFAULT true,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_regions" PRIMARY KEY ("code"),
        CONSTRAINT "chk_regions_code" CHECK ("code" ~ '^[A-Z]{2,8}$')
      )
    `);
    // the table may come from the entity sync (other PK name, check maybe present under the same name): normalise
    await queryRunner.query(`
      DO $$
      DECLARE pk text;
      BEGIN
        SELECT conname INTO pk FROM pg_constraint
          WHERE conrelid = 'regions'::regclass AND contype = 'p';
        IF pk IS NOT NULL AND pk <> 'pk_regions' THEN
          EXECUTE format('ALTER TABLE "regions" RENAME CONSTRAINT %I TO "pk_regions"', pk);
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'chk_regions_code' AND conrelid = 'regions'::regclass
        ) THEN
          ALTER TABLE "regions" ADD CONSTRAINT "chk_regions_code" CHECK ("code" ~ '^[A-Z]{2,8}$');
        END IF;
      END
      $$
    `);
    await queryRunner.query(`
      INSERT INTO "regions" ("code", "name", "iana_tz") VALUES
        ('TW', 'Taiwan', 'Asia/Taipei'),
        ('VN', 'Vietnam', 'Asia/Ho_Chi_Minh'),
        ('MY', 'Malaysia', 'Asia/Kuala_Lumpur'),
        ('SG', 'Singapore', 'Asia/Singapore')
      ON CONFLICT ("code") DO NOTHING
    `);

    // users: the region the user has chosen now
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "region_code" varchar(8) NOT NULL DEFAULT 'TW'`,
    );
    await this.addFk(queryRunner, 'users', 'fk_users_region');

    // orders: backfill TW through a temporary default, then no default (a forgotten path must fail)
    await queryRunner.query(
      `ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "region_code" varchar(8) NOT NULL DEFAULT 'TW'`,
    );
    await queryRunner.query(
      `ALTER TABLE "orders" ALTER COLUMN "region_code" DROP DEFAULT`,
    );
    await this.addFk(queryRunner, 'orders', 'fk_orders_region');
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_orders_region_code" ON "orders" ("region_code")`,
    );

    // rank snapshots: the region at capture time
    await queryRunner.query(
      `ALTER TABLE "quarterly_rank_snapshots" ADD COLUMN IF NOT EXISTS "region_code" varchar(8) NOT NULL DEFAULT 'TW'`,
    );
    await this.addFk(
      queryRunner,
      'quarterly_rank_snapshots',
      'fk_quarterly_rank_snapshots_region',
    );

    // INV-G2: an order never changes region
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION orders_region_immutable() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'orders.region_code is immutable (order %: % -> %)', OLD.id, OLD.region_code, NEW.region_code;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_orders_region_immutable" ON "orders"`,
    );
    await queryRunner.query(`
      CREATE TRIGGER "trg_orders_region_immutable"
      BEFORE UPDATE OF "region_code" ON "orders"
      FOR EACH ROW WHEN (OLD."region_code" IS DISTINCT FROM NEW."region_code")
      EXECUTE FUNCTION orders_region_immutable()
    `);
  }

  private async addFk(
    queryRunner: QueryRunner,
    table: string,
    name: string,
  ): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = '${name}' AND conrelid = '${table}'::regclass
        ) THEN
          ALTER TABLE "${table}" ADD CONSTRAINT "${name}"
            FOREIGN KEY ("region_code") REFERENCES "regions" ("code");
        END IF;
      END
      $$
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_orders_region_immutable" ON "orders"`,
    );
    await queryRunner.query(`DROP FUNCTION IF EXISTS orders_region_immutable()`);
    await queryRunner.query(
      `ALTER TABLE "quarterly_rank_snapshots" DROP CONSTRAINT IF EXISTS "fk_quarterly_rank_snapshots_region"`,
    );
    await queryRunner.query(
      `ALTER TABLE "quarterly_rank_snapshots" DROP COLUMN IF EXISTS "region_code"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_orders_region_code"`);
    await queryRunner.query(
      `ALTER TABLE "orders" DROP CONSTRAINT IF EXISTS "fk_orders_region"`,
    );
    await queryRunner.query(
      `ALTER TABLE "orders" DROP COLUMN IF EXISTS "region_code"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "fk_users_region"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "region_code"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "regions"`);
  }
}
