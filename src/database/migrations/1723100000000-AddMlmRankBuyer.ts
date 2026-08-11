import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddMlmRankBuyer1723100000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    // Empty/local DBs may not have baseline tables yet (sync runs after migrationsRun).
    if (!(await queryRunner.getTable('mlm_rank_configs'))) {
      return;
    }

    // Ensure name_i18n column exists (may not exist on older prod DBs)
    await queryRunner.query(`
      ALTER TABLE mlm_rank_configs
        ADD COLUMN IF NOT EXISTS name_i18n JSONB NOT NULL DEFAULT '{}';
    `);

    // Upsert ALL rank configs with full i18n (vi, en, zh-TW)
    await queryRunner.query(`
      INSERT INTO mlm_rank_configs (rank, name, name_i18n, team_percent, referral_percent, global_fund_tier, is_active)
      VALUES
        (0,  'Người mua hàng',        '{"vi":"Người mua hàng","en":"Buyer","zh-TW":"買家"}',                                0.0000, 0.0000,  NULL, TRUE),
        (1,  'Nhà phân phối',         '{"vi":"Nhà phân phối","en":"Distributor","zh-TW":"經銷商"}',                         0.0000, 5.0000,  NULL, TRUE),
        (2,  'Nhà phân phối khu vực', '{"vi":"Nhà phân phối khu vực","en":"Regional Distributor","zh-TW":"區域經銷商"}',     0.0000, 5.0000,  NULL, TRUE),
        (3,  'Đại lý',                '{"vi":"Đại lý","en":"Agency","zh-TW":"代理商"}',                                     2.0000, 7.0000,  NULL, TRUE),
        (4,  'Đại lý khu vực',        '{"vi":"Đại lý khu vực","en":"Regional Agency","zh-TW":"區域代理商"}',                 4.0000, 8.0000,  NULL, TRUE),
        (5,  'Giám đốc',              '{"vi":"Giám đốc","en":"Director","zh-TW":"總監"}',                                   6.0000, 9.0000,  5,    TRUE),
        (6,  'Tổng tài',              '{"vi":"Tổng tài","en":"Tong Tai","zh-TW":"總裁"}',                                   8.0000, 10.0000, 6,    TRUE),
        (7,  'Hoàng quan',            '{"vi":"Hoàng quan","en":"Hoang Quan","zh-TW":"皇冠"}',                              10.0000, 10.0000, 7,    TRUE),
        (8,  'Hoàng quan 1 sao',      '{"vi":"Hoàng quan 1 sao","en":"Hoang Quan 1-Star","zh-TW":"皇冠一星"}',             11.0000, 10.0000, 7,    TRUE),
        (9,  'Hoàng quan 2 sao',      '{"vi":"Hoàng quan 2 sao","en":"Hoang Quan 2-Star","zh-TW":"皇冠二星"}',             12.0000, 10.0000, 7,    TRUE),
        (10, 'Hoàng quan 3 sao',      '{"vi":"Hoàng quan 3 sao","en":"Hoang Quan 3-Star","zh-TW":"皇冠三星"}',             13.0000, 10.0000, 10,   TRUE)
      ON CONFLICT (rank) DO UPDATE SET
        name             = EXCLUDED.name,
        name_i18n        = EXCLUDED.name_i18n,
        team_percent     = EXCLUDED.team_percent,
        referral_percent = EXCLUDED.referral_percent,
        global_fund_tier = EXCLUDED.global_fund_tier,
        is_active        = EXCLUDED.is_active;
    `);

    // Reset existing users with rank 1 who do NOT have SELLER role back to rank 0
    if (await queryRunner.getTable('users')) {
      await queryRunner.query(`
        UPDATE users
        SET mlm_rank = 0
        WHERE mlm_rank = 1
          AND roles NOT LIKE '%SELLER%';
      `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Revert non-seller users back to rank 1
    await queryRunner.query(`
      UPDATE users
      SET mlm_rank = 1
      WHERE mlm_rank = 0;
    `);

    await queryRunner.query(`
      DELETE FROM mlm_rank_configs WHERE rank = 0;
    `);
  }
}
