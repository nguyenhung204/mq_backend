import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

export enum RefundObligationStatus {
  OPEN = 'OPEN',
}

/**
 * M9: the buyer paid off-platform and the order was cancelled afterwards —
 * the seller owes a refund. One row per order. Records the obligation only;
 * the platform moves no money.
 */
@Entity({ name: 'order_refund_obligations' })
@Index('idx_order_refund_obligations_status', ['status', 'createdAt'])
export class OrderRefundObligation {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index('uq_order_refund_obligations_order_id', { unique: true })
  @Column({ name: 'order_id', type: 'uuid' })
  orderId: string;

  @Column({ type: 'numeric', precision: 14, scale: 2 })
  amount: string;

  @Column({ type: 'varchar', length: 8 })
  currency: string;

  @Column({ type: 'text' })
  reason: string;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;

  @Column({
    type: 'varchar',
    length: 16,
    default: RefundObligationStatus.OPEN,
  })
  status: RefundObligationStatus;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
