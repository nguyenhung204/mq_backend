import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 'monthly_volume_snapshots' })
export class MonthlyVolumeSnapshot {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId: string;

  @PrimaryColumn({ name: 'year_month', type: 'varchar', length: 7 })
  yearMonth: string;

  @Column({ name: 'personal_pv', type: 'numeric', precision: 14, scale: 2 })
  personalPv: string;

  @Column({ name: 'downline_pv', type: 'numeric', precision: 14, scale: 2 })
  downlinePv: string;

  /** MQ-09: rank at the month's first settlement run; every re-run pays on it. NULL for months settled before MQ-09. */
  @Column({ name: 'mlm_rank', type: 'smallint', nullable: true })
  mlmRank: number | null;

  @Column({ name: 'computed_at', type: 'timestamptz' })
  computedAt: Date;
}
