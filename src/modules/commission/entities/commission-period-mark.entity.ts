import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 'commission_period_marks' })
export class CommissionPeriodMark {
  /** YYYY-MM */
  @PrimaryColumn({ name: 'year_month', type: 'varchar', length: 7 })
  yearMonth: string;

  @Column({ name: 'marked_at', type: 'timestamptz' })
  markedAt: Date;

  @Column({ name: 'marked_by', type: 'uuid' })
  markedBy: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note: string | null;
}
