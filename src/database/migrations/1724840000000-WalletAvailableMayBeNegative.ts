import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * MQ-04: a commission clawback may take `available_balance` below zero, so the M14 CHECK is replaced by one on
 * `frozen_balance` only. No data is changed. Idempotent (migrations run on every boot).
 * `down` puts the old CHECK back NOT VALID: negative rows stay, but any later write to them would be refused.
 */
export class WalletAvailableMayBeNegative1724840000000 implements MigrationInterface {
  name = 'WalletAvailableMayBeNegative1724840000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF to_regclass('wallets') IS NULL THEN
          RAISE NOTICE 'wallets does not exist; skipping';
        ELSE
          ALTER TABLE "wallets" DROP CONSTRAINT IF EXISTS "chk_wallets_balances_non_negative";
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = 'chk_wallets_frozen_non_negative' AND conrelid = 'wallets'::regclass
          ) THEN
            ALTER TABLE "wallets"
              ADD CONSTRAINT "chk_wallets_frozen_non_negative" CHECK ("frozen_balance" >= 0) NOT VALID;
          END IF;
        END IF;
      END
      $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF to_regclass('wallets') IS NOT NULL THEN
          ALTER TABLE "wallets" DROP CONSTRAINT IF EXISTS "chk_wallets_frozen_non_negative";
          ALTER TABLE "wallets"
            ADD CONSTRAINT "chk_wallets_balances_non_negative"
            CHECK ("available_balance" >= 0 AND "frozen_balance" >= 0) NOT VALID;
        END IF;
      END
      $$;
    `);
  }
}
