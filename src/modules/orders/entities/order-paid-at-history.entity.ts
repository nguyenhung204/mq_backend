import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** C1-9: append-only record of a SUPER_ADMIN edit of orders.paid_at (who, when, old, new, why). */
@Entity({ name: 'order_paid_at_history' })
export class OrderPaidAtHistory {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ name: 'order_id', type: 'uuid' })
  orderId: string;

  @Column({ name: 'changed_by', type: 'uuid' })
  changedBy: string;

  @Column({ name: 'changed_at', type: 'timestamptz', default: () => 'clock_timestamp()' })
  changedAt: Date;

  @Column({ name: 'old_paid_at', type: 'timestamptz' })
  oldPaidAt: Date;

  @Column({ name: 'new_paid_at', type: 'timestamptz' })
  newPaidAt: Date;

  @Column({ type: 'text' })
  reason: string;
}
