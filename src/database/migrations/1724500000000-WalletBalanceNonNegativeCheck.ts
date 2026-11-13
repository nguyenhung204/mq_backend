import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * M14: wallet invariant is `balance = available + frozen` (withdraw writes OUT
 * twice: freeze then complete), and neither part may go negative.
 *
 * Additive and non-blocking: the CHECK is added NOT VALID, so existing rows are
 * not scanned/rejected and no data is changed; it only guards new/updated rows.
 * Idempotent (skips when the constraint already exists).
 *
 * Optional follow-up once no negative rows exist (run manually in a window):
 *   ALTER TABLE wallets VALIDATE CONSTRAINT chk_wallets_balances_non_negative;
 * Pre-check: SELECT id FROM wallets WHERE available_balance < 0 OR frozen_balance < 0;
 */
export class WalletBalanceNonNegativeCheck1724500000000
  implements MigrationInterface
{
  name = 'WalletBalanceNonNegativeCheck1724500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF to_regclass('wallets') IS NULL THEN
          RAISE NOTICE 'wallets does not exist; skipping chk_wallets_balances_non_negative';
        ELSIF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'chk_wallets_balances_non_negative'
            AND conrelid = 'wallets'::regclass
        ) THEN
          ALTER TABLE "wallets"
            ADD CONSTRAINT "chk_wallets_balances_non_negative"
            CHECK ("available_balance" >= 0 AND "frozen_balance" >= 0) NOT VALID;
        END IF;
      END
      $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "wallets"
        DROP CONSTRAINT IF EXISTS "chk_wallets_balances_non_negative"
    `);
  }
}
