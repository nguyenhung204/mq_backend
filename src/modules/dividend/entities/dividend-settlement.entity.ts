import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

export type DividendSettlementStatus = 'RUNNING' | 'COMPLETED' | 'FAILED';

/**
 * C5: one row per dividend quarter. The snapshot columns (pool, remainder, tax, intervals, fx, peg, lock/snapshot instants,
 * hash, item count) are written ONCE with the items and never change (a DB trigger refuses it). Money is bigint cents of
 * TWD, kept as strings (never a JS float). Only `status`, `paid_total_twd_cents`, `finished_at`, `meta` move afterwards.
 * Rows are never deleted. Read through raw SQL / conditional UPDATEs (never a whole-entity save).
 */
@Entity({ name: 'dividend_settlements' })
@Index('uq_dividend_settlements_quarter', ['quarter'], { unique: true })
export class DividendSettlement {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 6 })
  quarter: string;

  @Column({ type: 'varchar', length: 16, default: 'RUNNING' })
  status: DividendSettlementStatus;

  /** the fund the report distributed (0 when nobody holds a slot), TWD cents */
  @Column({ name: 'pool_cents', type: 'bigint' })
  poolCents: string;

  /** what flooring to whole TWD leaves (the "difference income" line), TWD cents */
  @Column({ name: 'remainder_cents', type: 'bigint' })
  remainderCents: string;

  /** sum of the items actually CREDITED, TWD cents (0 until COMPLETED) */
  @Column({ name: 'paid_total_twd_cents', type: 'bigint', default: 0 })
  paidTotalTwdCents: string;

  @Column({ name: 'total_slots', type: 'int' })
  totalSlots: number;

  @Column({ name: 'item_count', type: 'int' })
  itemCount: number;

  @Column({ name: 'tax_bps', type: 'int' })
  taxBps: number;

  @Column({ name: 'rate_intervals', type: 'jsonb' })
  rateIntervals: unknown;

  /** unused since 1 point = 1 TWD; only old rows have a value */
  @Column({ name: 'fx_rate', type: 'double precision', nullable: true })
  fxRate: number | null;

  /** unused since 1 point = 1 TWD; only old rows have a value */
  @Column({ name: 'point_usd_value', type: 'double precision', nullable: true })
  pointUsdValue: number | null;

  @Column({ name: 'lock_at', type: 'timestamptz' })
  lockAt: Date;

  @Column({ name: 'snapshot_at', type: 'timestamptz' })
  snapshotAt: Date;

  /** sha256 of the canonical snapshot (quarter, pool, remainder, tax, intervals, fx, peg, items) */
  @Column({ name: 'report_hash', type: 'varchar', length: 64 })
  reportHash: string;

  @Column({ name: 'finished_at', type: 'timestamptz', nullable: true })
  finishedAt: Date | null;

  @Column({ type: 'jsonb', nullable: true })
  meta: Record<string, unknown> | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
