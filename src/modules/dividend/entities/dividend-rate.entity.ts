import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Immutable dividend rate history (a DB trigger rejects UPDATE/DELETE and any
 * effective date in the past). `seq` orders rows created for the same date:
 * the latest one wins, so a wrong FUTURE rate can be superseded.
 */
@Entity({ name: 'dividend_rates' })
@Index('idx_dividend_rates_effective', ['effectiveDate', 'seq'])
export class DividendRate {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'bigint', generated: 'increment', unique: true })
  seq: string;

  /** Basis points: 1000 = 10%. */
  @Column({ name: 'rate_bps', type: 'int' })
  rateBps: number;

  /** First Asia/Taipei calendar day the rate applies to. */
  @Column({ name: 'effective_date', type: 'date' })
  effectiveDate: string;

  @Column({ type: 'text' })
  reason: string;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
