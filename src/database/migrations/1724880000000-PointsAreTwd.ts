import { MigrationInterface, QueryRunner } from 'typeorm';

/** 1 point = 1 TWD: a dividend settlement no longer records a USD rate. Old rows keep theirs. */
export class PointsAreTwd1724880000000 implements MigrationInterface {
  name = 'PointsAreTwd1724880000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "dividend_settlements" ALTER COLUMN "fx_rate" DROP NOT NULL`);
    await queryRunner.query(`ALTER TABLE "dividend_settlements" ALTER COLUMN "point_usd_value" DROP NOT NULL`);
  }

  public async down(): Promise<void> {
    // rows written since up() have no rate: putting NOT NULL back would need invented values
  }
}
