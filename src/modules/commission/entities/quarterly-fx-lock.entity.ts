import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
} from 'typeorm';

@Entity({ name: 'quarterly_fx_locks' })
export class QuarterlyFxLock {
  @PrimaryColumn({ name: 'period_key', type: 'varchar', length: 7 })
  periodKey: string;

  /** Intended FX lock calendar date (Q+1 in GMT+8). */
  @Column({ name: 'fx_date', type: 'timestamptz' })
  fxDate: Date;

  /** Actual rate timestamp used (may be previous business day). */
  @Column({ name: 'as_of', type: 'timestamptz' })
  asOf: Date;

  @Column({ type: 'varchar', length: 32 })
  source: string;

  @Column({ type: 'jsonb' })
  rates: Record<string, number>;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
