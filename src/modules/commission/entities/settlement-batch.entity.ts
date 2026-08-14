import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type SettlementBatchStatus =
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'
  | 'PARTIAL';

@Entity({ name: 'settlement_batches' })
@Index(['periodYearMonth', 'policyKey'], { unique: true })
export class SettlementBatch {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** Month `YYYY-MM` or quarter `YYYYQn` (both fit varchar(7)). */
  @Column({ name: 'period_year_month', type: 'varchar', length: 7 })
  periodYearMonth: string;

  /** e.g. monthly-commission-v1 / quarterly-global-v1 */
  @Column({ name: 'policy_key', type: 'varchar', length: 64 })
  policyKey: string;

  @Column({ type: 'varchar', length: 16, default: 'RUNNING' })
  status: SettlementBatchStatus;

  @Column({ name: 'locked_at', type: 'timestamptz', nullable: true })
  lockedAt: Date | null;

  @Column({ type: 'simple-json', nullable: true })
  meta: Record<string, unknown> | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}

@Entity({ name: 'global_fund_settlements' })
@Index(['periodYearMonth', 'tier'], { unique: true })
export class GlobalFundSettlement {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** Month `YYYY-MM` or quarter `YYYYQn`. */
  @Column({ name: 'period_year_month', type: 'varchar', length: 7 })
  periodYearMonth: string;

  /** Quarter key `2026Q2`; null on legacy monthly GLOBAL rows. */
  @Column({ name: 'period_key', type: 'varchar', length: 7, nullable: true })
  periodKey: string | null;

  @Column({ name: 'period_start', type: 'timestamptz', nullable: true })
  periodStart: Date | null;

  @Column({ name: 'period_end', type: 'timestamptz', nullable: true })
  periodEnd: Date | null;

  @Column({ name: 'gmv_twd', type: 'numeric', precision: 14, scale: 2, nullable: true })
  gmvTwd: string | null;

  @Column({ name: 'fx_as_of', type: 'timestamptz', nullable: true })
  fxAsOf: Date | null;

  @Column({ type: 'int' })
  tier: number;

  @Column({ type: 'varchar', length: 16 })
  status: 'PAID' | 'COMPANY_KEPT';

  @Column({ name: 'pool_amount', type: 'numeric', precision: 14, scale: 2 })
  poolAmount: string;

  @Column({ name: 'paid_total', type: 'numeric', precision: 14, scale: 2, default: 0 })
  paidTotal: string;

  @Column({ name: 'eligible_count', type: 'int', default: 0 })
  eligibleCount: number;

  @Column({ type: 'varchar', length: 200, nullable: true })
  reason: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
