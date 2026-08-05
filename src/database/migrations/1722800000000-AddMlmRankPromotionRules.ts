import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddMlmRankPromotionRules1722800000000
  implements MigrationInterface
{
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS mlm_rank_promotion_rules (
        id                SERIAL       PRIMARY KEY,
        from_rank         SMALLINT     NOT NULL,
        to_rank           SMALLINT     NOT NULL,
        mode              VARCHAR(32)  NOT NULL,
        required_f1_rank  SMALLINT,
        count             SMALLINT     NOT NULL,
        is_active         BOOLEAN      NOT NULL DEFAULT TRUE
      );
    `);

    // Seed default promotion rules (idempotent — skip if rows exist)
    await queryRunner.query(`
      INSERT INTO mlm_rank_promotion_rules (from_rank, to_rank, mode, required_f1_rank, count, is_active)
      SELECT * FROM (VALUES
        (0, 1, 'seller_granted', NULL::SMALLINT, 0, true),
        (1, 2, 'f1_rank', 1::SMALLINT, 2, true),
        (2, 3, 'f1_rank', 2::SMALLINT, 2, true),
        (3, 4, 'f1_rank', 3::SMALLINT, 2, true),
        (4, 5, 'f1_rank', 4::SMALLINT, 2, true),
        (5, 6, 'f1_rank', 5::SMALLINT, 2, true),
        (6, 7, 'f1_rank', 6::SMALLINT, 2, true),
        (7, 8, 'f1_rank', 7::SMALLINT, 3, true),
        (8, 9, 'f1_rank', 8::SMALLINT, 3, true),
        (9, 10, 'f1_rank', 9::SMALLINT, 2, true)
      ) AS v(from_rank, to_rank, mode, required_f1_rank, count, is_active)
      WHERE NOT EXISTS (SELECT 1 FROM mlm_rank_promotion_rules LIMIT 1);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS mlm_rank_promotion_rules;`);
  }
}
