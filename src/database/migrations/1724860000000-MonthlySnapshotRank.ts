import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * MQ-09: the rank each member had when the month's TEAM bonus was settled is kept with the month's volume snapshot.
 * Months settled before this column exist keep NULL (a COMPLETED month is never recalculated).
 */
export class MonthlySnapshotRank1724860000000 implements MigrationInterface {
  name = 'MonthlySnapshotRank1724860000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE IF EXISTS "monthly_volume_snapshots" ADD COLUMN IF NOT EXISTS "mlm_rank" smallint`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE IF EXISTS "monthly_volume_snapshots" DROP COLUMN IF EXISTS "mlm_rank"`);
  }
}
