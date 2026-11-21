import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * CR C4 (client Q3 / D4): sub-accounts. A sub-account IS a normal `users` row (so orders, wallet and commission run
 * unchanged); it also points at the account that owns it.
 *
 *  - users.parent_account_id: the owner (NULL = a normal / root account). Written once at creation, never changed
 *    (trigger). For a sub-account `referrer_id` = `parent_account_id` and the closure tree follows, written by the service.
 *  - users.root_account_id: the top of the parent chain (= the row itself when it has no parent). Filled by a BEFORE
 *    INSERT trigger when the insert does not set it, so every insert path (specs, seeds, future code) gets a value; legacy
 *    rows are backfilled. The column stays NULLABLE on purpose: the entity sync (TYPEORM_SYNC / DB specs) builds the
 *    column without the trigger and raw `INSERT INTO users (...)` in many specs must keep working; readers use
 *    COALESCE(root_account_id, id). Immutable once set (trigger).
 *  - users.sub_account_count: live direct children (counter pattern: conditional UPDATE under the parent row lock).
 *    CHECK >= 0.
 *  - sub_account_invites: one-time, expiring invite tokens (only the sha256 of the token is stored).
 *
 * Robust on a database the ENTITY SYNC touched first: columns IF NOT EXISTS, every constraint / index / trigger is
 * (re)created when missing (`src/database/sub-accounts-sync-guard.ts` re-applies this after a sync, which drops the
 * self-referencing FKs because entities carry no relation). Additive and idempotent. Not deployed yet: a dev DB that ran
 * an earlier version of this migration must revert and re-run it.
 */
export class SubAccounts1724820000000 implements MigrationInterface {
  name = 'SubAccounts1724820000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "parent_account_id" uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "root_account_id" uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "sub_account_count" integer NOT NULL DEFAULT 0`,
    );
    // legacy rows: every existing account is its own root (no trigger attached yet, so the backfill is allowed)
    await queryRunner.query(
      `UPDATE "users" SET "root_account_id" = "id" WHERE "root_account_id" IS NULL`,
    );

    await this.addConstraint(
      queryRunner,
      'chk_users_not_own_parent',
      `CHECK ("parent_account_id" IS NULL OR "parent_account_id" <> "id")`,
    );
    await this.addConstraint(
      queryRunner,
      'chk_users_sub_account_count',
      `CHECK ("sub_account_count" >= 0)`,
    );
    await this.addConstraint(
      queryRunner,
      'fk_users_parent_account',
      `FOREIGN KEY ("parent_account_id") REFERENCES "users" ("id") ON DELETE RESTRICT`,
    );
    await this.addConstraint(
      queryRunner,
      'fk_users_root_account',
      `FOREIGN KEY ("root_account_id") REFERENCES "users" ("id") ON DELETE RESTRICT`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_users_parent_account_id" ON "users" ("parent_account_id") WHERE "parent_account_id" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_users_root_account_id" ON "users" ("root_account_id")`,
    );

    // the expiry sweep reads unclaimed reservations oldest first: a small partial index keeps that cheap on a big users table
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_users_pending_activation_created" ON "users" ("created_at") WHERE "status" = 'PENDING_ACTIVATION'`,
    );

    // root filled on insert when the insert does not set it
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION users_fill_root_account() RETURNS trigger AS $$
      BEGIN
        IF NEW.root_account_id IS NULL THEN
          IF NEW.parent_account_id IS NULL THEN
            NEW.root_account_id := NEW.id;
          ELSE
            SELECT COALESCE(p.root_account_id, p.id) INTO NEW.root_account_id
              FROM users p WHERE p.id = NEW.parent_account_id;
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_users_fill_root_account" ON "users"`,
    );
    await queryRunner.query(`
      CREATE TRIGGER "trg_users_fill_root_account"
      BEFORE INSERT ON "users"
      FOR EACH ROW EXECUTE FUNCTION users_fill_root_account()
    `);

    // INV-S2/S3: the owner never changes after creation, the root never changes once set
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION users_account_tree_immutable() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'users.parent_account_id / root_account_id are immutable (user %)', OLD.id;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_users_account_tree_immutable" ON "users"`,
    );
    await queryRunner.query(`
      CREATE TRIGGER "trg_users_account_tree_immutable"
      BEFORE UPDATE OF "parent_account_id", "root_account_id" ON "users"
      FOR EACH ROW WHEN (
        OLD."parent_account_id" IS DISTINCT FROM NEW."parent_account_id"
        OR (OLD."root_account_id" IS NOT NULL AND OLD."root_account_id" IS DISTINCT FROM NEW."root_account_id")
      )
      EXECUTE FUNCTION users_account_tree_immutable()
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "sub_account_invites" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "parent_id" uuid NOT NULL,
        "token_hash" varchar(64) NOT NULL,
        "created_by" uuid NOT NULL,
        "expires_at" TIMESTAMPTZ NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'PENDING',
        "used_by_user_id" uuid,
        "used_at" TIMESTAMPTZ,
        "revoked_at" TIMESTAMPTZ,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_sub_account_invites" PRIMARY KEY ("id"),
        CONSTRAINT "chk_sub_account_invites_status" CHECK ("status" IN ('PENDING', 'USED', 'REVOKED'))
      )
    `);
    // a table made by the entity sync has a TypeORM-named primary key: normalise the name
    await queryRunner.query(`
      DO $$
      DECLARE pk text;
      BEGIN
        SELECT conname INTO pk FROM pg_constraint
          WHERE conrelid = 'sub_account_invites'::regclass AND contype = 'p';
        IF pk IS NOT NULL AND pk <> 'pk_sub_account_invites' THEN
          EXECUTE format('ALTER TABLE "sub_account_invites" RENAME CONSTRAINT %I TO "pk_sub_account_invites"', pk);
        END IF;
      END
      $$
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_sub_account_invites_token_hash" ON "sub_account_invites" ("token_hash")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_sub_account_invites_parent_status" ON "sub_account_invites" ("parent_id", "status")`,
    );
    await this.addConstraint(
      queryRunner,
      'fk_sub_account_invites_parent',
      `FOREIGN KEY ("parent_id") REFERENCES "users" ("id")`,
      'sub_account_invites',
    );
  }

  private async addConstraint(
    queryRunner: QueryRunner,
    name: string,
    definition: string,
    table = 'users',
  ): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = '${name}' AND conrelid = '${table}'::regclass
        ) THEN
          ALTER TABLE "${table}" ADD CONSTRAINT "${name}" ${definition};
        END IF;
      END
      $$
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "sub_account_invites"`);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_users_account_tree_immutable" ON "users"`,
    );
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS users_account_tree_immutable()`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_users_fill_root_account" ON "users"`,
    );
    await queryRunner.query(`DROP FUNCTION IF EXISTS users_fill_root_account()`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_users_pending_activation_created"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_users_root_account_id"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_users_parent_account_id"`);
    for (const c of [
      'fk_users_root_account',
      'fk_users_parent_account',
      'chk_users_sub_account_count',
      'chk_users_not_own_parent',
    ]) {
      await queryRunner.query(`ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "${c}"`);
    }
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "sub_account_count"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "root_account_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "parent_account_id"`,
    );
  }
}
