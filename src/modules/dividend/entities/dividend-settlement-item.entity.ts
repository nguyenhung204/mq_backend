import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

export type DividendItemStatus = 'PENDING' | 'CREDITED' | 'SKIPPED_ZERO' | 'SKIPPED_NO_WALLET';

/**
 * C5: one row per (quarter, account). Amount and points are frozen at the snapshot (a DB trigger refuses a change);
 * a row leaves PENDING exactly once, in the transaction that credits the wallet (or skips the account).
 */
@Entity({ name: 'dividend_settlement_items' })
@Index('uq_dividend_settlement_items_quarter_user', ['quarter', 'userId'], { unique: true })
@Index('idx_dividend_settlement_items_quarter_status', ['quarter', 'status'])
@Index('idx_dividend_settlement_items_user', ['userId', 'quarter'])
export class DividendSettlementItem {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 6 })
  quarter: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  @Column({ type: 'int' })
  slots: number;

  /** the invariant: TWD cents (always a whole TWD x 100: the report floors to whole TWD) */
  @Column({ name: 'amount_twd_cents', type: 'bigint' })
  amountTwdCents: string;

  /** derived: TWD -> points with the fx rate and peg stored on the settlement */
  @Column({ type: 'numeric', precision: 14, scale: 2 })
  points: string;

  @Column({ type: 'varchar', length: 24, default: 'PENDING' })
  status: DividendItemStatus;

  @Column({ name: 'wallet_tx_id', type: 'uuid', nullable: true })
  walletTxId: string | null;

  @Column({ name: 'credited_at', type: 'timestamptz', nullable: true })
  creditedAt: Date | null;

  @Column({ type: 'jsonb', nullable: true })
  meta: Record<string, unknown> | null;

  /** failed payment attempts of this item (one per run that threw); the settlement stays RUNNING and the next run retries */
  @Column({ type: 'int', default: 0 })
  attempts: number;

  @Column({ name: 'last_error', type: 'text', nullable: true })
  lastError: string | null;

  @Column({ name: 'last_attempt_at', type: 'timestamptz', nullable: true })
  lastAttemptAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
