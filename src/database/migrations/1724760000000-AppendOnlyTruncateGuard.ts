import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * CR 11/11 review round 1: the append-only triggers of the settings history, the dividend
 * rates and the dividend slot entries are row-level and never fire for TRUNCATE. Add
 * statement-level BEFORE TRUNCATE triggers that refuse it. Additive and idempotent; down
 * removes only these triggers and the function. The three tables are created by earlier
 * migrations (1724700000000, 1724740000000, 1724750000000), which run first: this migration does
 * not create them and fails if one is missing.
 */
const TABLES = ['system_settings_history', 'dividend_rates', 'dividend_slot_entries'];

export class AppendOnlyTruncateGuard1724760000000 implements MigrationInterface {
  name = 'AppendOnlyTruncateGuard1724760000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION append_only_truncate_guard() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION '% is append-only: TRUNCATE is not allowed', TG_TABLE_NAME;
      END;
      $$ LANGUAGE plpgsql
    `);
    for (const t of TABLES) {
      await queryRunner.query(`DROP TRIGGER IF EXISTS "trg_${t}_no_truncate" ON "${t}"`);
      await queryRunner.query(`
        CREATE TRIGGER "trg_${t}_no_truncate"
        BEFORE TRUNCATE ON "${t}"
        FOR EACH STATEMENT EXECUTE FUNCTION append_only_truncate_guard()
      `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const t of TABLES) {
      await queryRunner.query(`DROP TRIGGER IF EXISTS "trg_${t}_no_truncate" ON "${t}"`);
    }
    await queryRunner.query(`DROP FUNCTION IF EXISTS append_only_truncate_guard()`);
  }
}
