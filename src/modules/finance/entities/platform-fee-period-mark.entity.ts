import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity({ name: 'platform_fee_period_marks' })
@Index('uq_platform_fee_period_marks_shop_ym', ['shopId', 'yearMonth'], {
  unique: true,
})
export class PlatformFeePeriodMark {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'shop_id', type: 'uuid' })
  shopId: string;

  /** YYYY-MM */
  @Column({ name: 'year_month', type: 'varchar', length: 7 })
  yearMonth: string;

  @Column({ name: 'marked_at', type: 'timestamptz' })
  markedAt: Date;

  @Column({ name: 'marked_by', type: 'uuid' })
  markedBy: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note: string | null;
}
