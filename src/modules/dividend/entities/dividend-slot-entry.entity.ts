import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export type DividendSlotKind = 'SET' | 'TRANSFER_OUT' | 'TRANSFER_IN';

/**
 * Append-only version of one root account's slot count (a DB trigger rejects
 * UPDATE/DELETE). The count for quarter Q is the latest version (by quarter,
 * then seq) with quarter <= Q; it counts as 0 when `expiresAt` is at or before
 * the end of Q.
 */
@Entity({ name: 'dividend_slot_entries' })
@Index('idx_dividend_slot_entries_user_quarter', ['userId', 'quarter', 'seq'])
export class DividendSlotEntry {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'bigint', generated: 'increment', unique: true })
  seq: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  /** Quarter the version takes effect from, e.g. 2026Q4. */
  @Column({ type: 'varchar', length: 6 })
  quarter: string;

  @Column({ type: 'int' })
  slots: number;

  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt: Date | null;

  @Column({ type: 'varchar', length: 16 })
  kind: DividendSlotKind;

  @Index('idx_dividend_slot_entries_transfer')
  @Column({ name: 'transfer_id', type: 'uuid', nullable: true })
  transferId: string | null;

  @Column({ name: 'counterparty_user_id', type: 'uuid', nullable: true })
  counterpartyUserId: string | null;

  @Column({ type: 'text' })
  reason: string;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
