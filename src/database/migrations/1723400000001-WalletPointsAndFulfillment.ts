import { MigrationInterface, QueryRunner } from 'typeorm';

export class WalletPointsAndFulfillment1723400000001
  implements MigrationInterface
{
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE orders
        ADD COLUMN IF NOT EXISTS fulfillment_escalated_at TIMESTAMPTZ NULL;
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS order_fulfillment_complaints (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        order_id UUID NOT NULL,
        buyer_id UUID NOT NULL,
        shop_id UUID NOT NULL,
        reason VARCHAR(500) NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'OPEN',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_order_fulfillment_complaints_order
        ON order_fulfillment_complaints (order_id);
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_order_fulfillment_complaints_buyer
        ON order_fulfillment_complaints (buyer_id);
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_order_fulfillment_complaints_shop
        ON order_fulfillment_complaints (shop_id);
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_order_fulfillment_complaints_status
        ON order_fulfillment_complaints (status);
    `);

    await queryRunner.query(`
      UPDATE wallets
      SET
        available_balance = ROUND(((available_balance::numeric * 0.031) / 0.99999)::numeric, 2),
        frozen_balance = ROUND(((frozen_balance::numeric * 0.031) / 0.99999)::numeric, 2),
        currency = 'PTS'
      WHERE currency = 'TWD' OR currency IS NULL;
    `);

    await queryRunner.query(`
      ALTER TABLE wallets
        ALTER COLUMN currency SET DEFAULT 'PTS';
    `);

    await queryRunner.query(`
      ALTER TABLE payout_requests
        ADD COLUMN IF NOT EXISTS fiat_amount NUMERIC(14,2) NULL,
        ALTER COLUMN currency SET DEFAULT 'PTS';
    `);

    await queryRunner.query(`
      COMMENT ON COLUMN payout_requests.currency IS
        'Wallet payout request currency. New rows use PTS; fiat_amount stores optional payout fiat equivalent.';
    `);

    await queryRunner.query(`
      COMMENT ON TABLE commission_ledger IS
        'PENDING commission rows remain pending; flushPendingCredits converts at credit time.';
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      COMMENT ON TABLE commission_ledger IS NULL;
    `);
    await queryRunner.query(`
      COMMENT ON COLUMN payout_requests.currency IS NULL;
    `);
    await queryRunner.query(`
      ALTER TABLE payout_requests
        ALTER COLUMN currency SET DEFAULT 'TWD',
        DROP COLUMN IF EXISTS fiat_amount;
    `);
    await queryRunner.query(`
      ALTER TABLE wallets
        ALTER COLUMN currency SET DEFAULT 'TWD';
    `);
    await queryRunner.query(
      `DROP INDEX IF EXISTS idx_order_fulfillment_complaints_status;`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS idx_order_fulfillment_complaints_shop;`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS idx_order_fulfillment_complaints_buyer;`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS idx_order_fulfillment_complaints_order;`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS order_fulfillment_complaints;`,
    );
    await queryRunner.query(`
      ALTER TABLE orders
        DROP COLUMN IF EXISTS fulfillment_escalated_at;
    `);
  }
}
