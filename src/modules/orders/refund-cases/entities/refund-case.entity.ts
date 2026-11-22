import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { RefundCaseSource, RefundCaseStatus } from '../refund-case.constants';

/**
 * C2-1: one tracking record per refund owed to a buyer. No money moves in the wallet: the seller
 * transfers outside the system. Amounts are bigint cents (TypeORM returns them as strings).
 * Identity and amount columns are immutable (trigger); every status change has an event row
 * (deferred constraint trigger on event_seq).
 */
@Entity({ name: 'refund_cases' })
@Index('uq_refund_cases_source', ['sourceType', 'sourceId'], { unique: true })
@Index('idx_refund_cases_status_created', ['status', 'createdAt'])
export class RefundCase {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index('idx_refund_cases_order')
  @Column({ name: 'order_id', type: 'uuid' })
  orderId: string;

  @Column({ name: 'source_type', type: 'varchar', length: 8 })
  sourceType: RefundCaseSource;

  /** order_refund_obligations.id (CANCEL) or rma_requests.id (RMA). */
  @Column({ name: 'source_id', type: 'uuid' })
  sourceId: string;

  @Column({ name: 'shop_id', type: 'uuid' })
  shopId: string;

  @Column({ name: 'buyer_id', type: 'uuid' })
  buyerId: string;

  @Column({ name: 'amount_cents', type: 'bigint' })
  amountCents: string;

  @Column({ type: 'varchar', length: 8 })
  currency: string;

  @Column({
    name: 'display_currency',
    type: 'varchar',
    length: 3,
    nullable: true,
  })
  displayCurrency: string | null;

  @Column({ name: 'display_amount_cents', type: 'bigint', nullable: true })
  displayAmountCents: string | null;

  @Column({
    name: 'fx_rate',
    type: 'numeric',
    precision: 18,
    scale: 8,
    nullable: true,
  })
  fxRate: string | null;

  @Column({ name: 'is_partial', type: 'boolean', default: false })
  isPartial: boolean;

  @Column({ type: 'varchar', length: 24, default: RefundCaseStatus.OPEN })
  status: RefundCaseStatus;

  /** Number of the event that produced the current status. */
  @Column({ name: 'event_seq', type: 'int', default: 1 })
  eventSeq: number;

  @Column({ name: 'seller_marked_at', type: 'timestamptz', nullable: true })
  sellerMarkedAt: Date | null;

  @Column({
    name: 'seller_reference',
    type: 'varchar',
    length: 120,
    nullable: true,
  })
  sellerReference: string | null;

  @Column({ name: 'buyer_confirmed_at', type: 'timestamptz', nullable: true })
  buyerConfirmedAt: Date | null;

  @Column({ name: 'disputed_at', type: 'timestamptz', nullable: true })
  disputedAt: Date | null;

  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
