import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * CR 11/11 R2a: admin settings store. Two new tables, additive and idempotent.
 * `system_settings_history` is append-only (trigger rejects UPDATE/DELETE).
 * Nothing is seeded: a missing row means "registry default".
 */
export class SystemSettings1724700000000 implements MigrationInterface {
  name = 'SystemSettings1724700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "system_settings" (
        "key" varchar(64) NOT NULL,
        "value" jsonb,
        "updated_by" uuid,
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_system_settings" PRIMARY KEY ("key")
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "system_settings_history" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "key" varchar(64) NOT NULL,
        "old_value" jsonb,
        "new_value" jsonb,
        "changed_by" uuid,
        "reason" text NOT NULL,
        "at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_system_settings_history" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_system_settings_history_key_at" ON "system_settings_history" ("key", "at")`,
    );
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION system_settings_history_append_only() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'system_settings_history is append-only';
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_system_settings_history_append_only" ON "system_settings_history"`,
    );
    await queryRunner.query(`
      CREATE TRIGGER "trg_system_settings_history_append_only"
      BEFORE UPDATE OR DELETE ON "system_settings_history"
      FOR EACH ROW EXECUTE FUNCTION system_settings_history_append_only()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_system_settings_history_append_only" ON "system_settings_history"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "system_settings_history"`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS system_settings_history_append_only()`);
    await queryRunner.query(`DROP TABLE IF EXISTS "system_settings"`);
  }
}
