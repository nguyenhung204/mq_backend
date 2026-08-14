import { MigrationInterface, QueryRunner } from 'typeorm';

export class RmaSellerFirstFlow1723500000000 implements MigrationInterface {
  name = 'RmaSellerFirstFlow1723500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE rma_requests
        ALTER COLUMN status TYPE varchar(32),
        ALTER COLUMN status SET DEFAULT 'REQUESTED'
    `);
    await queryRunner.query(`
      UPDATE rma_requests SET status = 'REQUESTED' WHERE status = 'PENDING'
    `);
    await queryRunner.query(`
      ALTER TABLE rma_requests
        ADD COLUMN IF NOT EXISTS return_tracking_code varchar(120) NULL,
        ADD COLUMN IF NOT EXISTS return_carrier varchar(120) NULL,
        ADD COLUMN IF NOT EXISTS return_shipped_at timestamptz NULL,
        ADD COLUMN IF NOT EXISTS return_received_at timestamptz NULL,
        ADD COLUMN IF NOT EXISTS inspection_note varchar(500) NULL,
        ADD COLUMN IF NOT EXISTS dispute_reason varchar(500) NULL,
        ADD COLUMN IF NOT EXISTS disputed_at timestamptz NULL,
        ADD COLUMN IF NOT EXISTS status_changed_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        ADD COLUMN IF NOT EXISTS escalated_at timestamptz NULL
    `);
    await queryRunner.query(`
      UPDATE rma_requests
      SET status_changed_at = COALESCE(decided_at, updated_at, created_at)
      WHERE status_changed_at IS NULL
         OR status_changed_at = created_at
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_rma_requests_status_changed_at
        ON rma_requests (status_changed_at)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_rma_requests_escalated_at
        ON rma_requests (escalated_at)
      WHERE escalated_at IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS idx_rma_requests_escalated_at`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS idx_rma_requests_status_changed_at`,
    );
    await queryRunner.query(`
      ALTER TABLE rma_requests
        DROP COLUMN IF EXISTS escalated_at,
        DROP COLUMN IF EXISTS status_changed_at,
        DROP COLUMN IF EXISTS disputed_at,
        DROP COLUMN IF EXISTS dispute_reason,
        DROP COLUMN IF EXISTS inspection_note,
        DROP COLUMN IF EXISTS return_received_at,
        DROP COLUMN IF EXISTS return_shipped_at,
        DROP COLUMN IF EXISTS return_carrier,
        DROP COLUMN IF EXISTS return_tracking_code
    `);
    await queryRunner.query(`
      UPDATE rma_requests SET status = 'PENDING' WHERE status = 'REQUESTED'
    `);
    await queryRunner.query(`
      ALTER TABLE rma_requests
        ALTER COLUMN status TYPE varchar(20),
        ALTER COLUMN status SET DEFAULT 'PENDING'
    `);
  }
}
