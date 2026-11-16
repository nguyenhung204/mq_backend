import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * R6: daily scheduled backups. `scheduled` marks rows created by the 23:00 job
 * (never pruned: manual backups, scheduled = false); `pruned_at` records that the
 * stored file of an old scheduled backup was deleted (the row is kept as history).
 * Additive and idempotent; the NOT NULL column has a constant default so existing
 * rows become scheduled = false.
 */
export class BackupScheduled1724730000000 implements MigrationInterface {
  name = 'BackupScheduled1724730000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "backups" ADD COLUMN IF NOT EXISTS "scheduled" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "backups" ADD COLUMN IF NOT EXISTS "pruned_at" TIMESTAMPTZ NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "backups" DROP COLUMN IF EXISTS "pruned_at"`);
    await queryRunner.query(`ALTER TABLE "backups" DROP COLUMN IF EXISTS "scheduled"`);
  }
}
