import { MigrationInterface, QueryRunner } from 'typeorm';

export class NotificationCenter1724400000000 implements MigrationInterface {
  name = 'NotificationCenter1724400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "notification_targets" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "notification_id" uuid NOT NULL,
        "target_type" varchar(16) NOT NULL,
        "target_value" varchar(64) NULL,
        "shop_id" uuid NULL,
        CONSTRAINT "pk_notification_targets" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "notification_users" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "notification_id" uuid NOT NULL,
        "user_id" uuid NOT NULL,
        "read_at" TIMESTAMPTZ NULL,
        "deleted_at" TIMESTAMPTZ NULL,
        CONSTRAINT "pk_notification_users" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(`
      ALTER TABLE "notifications"
        ADD COLUMN IF NOT EXISTS "created_by" uuid NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "notifications"
        ADD COLUMN IF NOT EXISTS "expires_at" TIMESTAMPTZ NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "notifications"
        ADD COLUMN IF NOT EXISTS "recipient_count" INT NULL
    `);

    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'notifications'
            AND column_name = 'user_id'
        ) THEN
          INSERT INTO "notification_targets" ("notification_id", "target_type", "target_value")
          SELECT n.id, 'USER', n.user_id::text
          FROM "notifications" n
          WHERE n.user_id IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM "notification_targets" t WHERE t.notification_id = n.id
            );

          INSERT INTO "notification_users" ("notification_id", "user_id", "read_at")
          SELECT n.id, n.user_id, n.read_at
          FROM "notifications" n
          WHERE n.user_id IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM "notification_users" u
              WHERE u.notification_id = n.id AND u.user_id = n.user_id
            );
        END IF;
      END $$;
    `);

    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_notification_users_notif_user"
       ON "notification_users" ("notification_id", "user_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_notification_targets_notification_id"
       ON "notification_targets" ("notification_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_notification_targets_type_value"
       ON "notification_targets" ("target_type", "target_value")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_notification_targets_shop_id"
       ON "notification_targets" ("shop_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_notification_users_user_id"
       ON "notification_users" ("user_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_notifications_created_at"
       ON "notifications" ("created_at" DESC)`,
    );

    await queryRunner.query(`
      ALTER TABLE "notifications" DROP COLUMN IF EXISTS "read_at"
    `);
    await queryRunner.query(`
      ALTER TABLE "notifications" DROP COLUMN IF EXISTS "user_id"
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "notifications"
        ADD COLUMN IF NOT EXISTS "user_id" uuid NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "notifications"
        ADD COLUMN IF NOT EXISTS "read_at" TIMESTAMPTZ NULL
    `);
    await queryRunner.query(`
      UPDATE "notifications" n
      SET user_id = t.target_value::uuid
      FROM "notification_targets" t
      WHERE t.notification_id = n.id AND t.target_type = 'USER'
    `);
    await queryRunner.query(`
      UPDATE "notifications" n
      SET read_at = u.read_at
      FROM "notification_users" u
      WHERE u.notification_id = n.id
    `);
    await queryRunner.query(`DROP TABLE IF EXISTS "notification_users"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "notification_targets"`);
    await queryRunner.query(
      `ALTER TABLE "notifications" DROP COLUMN IF EXISTS "created_by"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" DROP COLUMN IF EXISTS "expires_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" DROP COLUMN IF EXISTS "recipient_count"`,
    );
  }
}
