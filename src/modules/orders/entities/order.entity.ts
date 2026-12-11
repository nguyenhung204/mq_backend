import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { ORDER_CURRENCY_TWD } from '../../../common/constants/order.constants';
import { OrderStatus } from '../../../common/constants/order-status';
import { PaymentMethod } from '../../../common/constants/payment-method';

export type PaymentProofHistoryEntry = {
  url: string | null;
  uploadedAt: string;
  rejectedReason?: string | null;
  purgedAt?: string | null;
};

export type OrderShippingAddress = {
  fullName: string;
  phone: string;
  line1: string;
  line2?: string;
  city: string;
  district?: string;
  postalCode?: string;
  country?: string;
};

@Entity({ name: 'orders' })
@Index('idx_orders_region_code', ['regionCode'])
export class Order {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 32 })
  code: string;

  @Index()
  @Column({ name: 'buyer_id', type: 'uuid' })
  buyerId: string;

  @Index()
  @Column({ name: 'shop_id', type: 'uuid' })
  shopId: string;

  @Index()
  @Column({ type: 'varchar', length: 32, default: OrderStatus.PENDING })
  status: OrderStatus;

  @Column({ type: 'numeric', precision: 12, scale: 2 })
  subtotal: string;

  @Column({ name: 'shipping_fee', type: 'numeric', precision: 12, scale: 2 })
  shippingFee: string;

  @Column({ type: 'numeric', precision: 12, scale: 2 })
  total: string;

  @Column({ type: 'varchar', length: 3, default: ORDER_CURRENCY_TWD })
  currency: string;

  /** Buyer display currency at checkout (FX snapshot; ledger stays TWD). */
  @Column({ name: 'display_currency', type: 'varchar', length: 3, nullable: true })
  displayCurrency: string | null;

  /** 1 TWD = fxRate display_currency at checkout time. */
  @Column({ name: 'fx_rate', type: 'numeric', precision: 18, scale: 8, nullable: true })
  fxRate: string | null;

  @Column({ name: 'fx_as_of', type: 'timestamptz', nullable: true })
  fxAsOf: Date | null;

  @Column({ name: 'display_total', type: 'numeric', precision: 12, scale: 2, nullable: true })
  displayTotal: string | null;

  @Column({ name: 'payment_method', type: 'varchar', length: 20 })
  paymentMethod: PaymentMethod;

  @Column({ name: 'shipping_address', type: 'simple-json' })
  shippingAddress: OrderShippingAddress;

  /** C3a: region the order was placed in (stamped at checkout, immutable: DB trigger; no DB default on purpose). */
  @Column({ name: 'region_code', type: 'varchar', length: 8 })
  regionCode: string;

  @Column({ name: 'cancel_reason', type: 'varchar', length: 500, nullable: true })
  cancelReason: string | null;

  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt: Date | null;

  /** Buyer-uploaded bank-transfer proof (OFF_PLATFORM / legacy COD). */
  @Column({ name: 'payment_proof_url', type: 'varchar', length: 2048, nullable: true })
  paymentProofUrl: string | null;

  @Column({ name: 'payment_proof_uploaded_at', type: 'timestamptz', nullable: true })
  paymentProofUploadedAt: Date | null;

  /** First successful proof upload — SLA 48h is anchored here and never resets. */
  @Column({ name: 'payment_first_proof_at', type: 'timestamptz', nullable: true })
  paymentFirstProofAt: Date | null;

  /** Set when the current bill was removed after the retention window. */
  @Column({ name: 'payment_proof_purged_at', type: 'timestamptz', nullable: true })
  paymentProofPurgedAt: Date | null;

  @Column({ name: 'payment_rejected_reason', type: 'varchar', length: 500, nullable: true })
  paymentRejectedReason: string | null;

  @Column({ name: 'payment_reject_count', type: 'int', default: 0 })
  paymentRejectCount: number;

  @Column({ name: 'payment_dispute_reason', type: 'varchar', length: 500, nullable: true })
  paymentDisputeReason: string | null;

  /** Previous bills kept for Admin compare (current proof stays on paymentProofUrl). */
  @Column({
    name: 'payment_proof_history',
    type: 'jsonb',
    default: () => "'[]'::jsonb",
  })
  paymentProofHistory: PaymentProofHistoryEntry[];

  /** Set when proof awaits seller review past ORDER_BILL_SELLER_REVIEW_HOURS. */
  @Column({ name: 'payment_escalated_at', type: 'timestamptz', nullable: true })
  paymentEscalatedAt: Date | null;

  /** Set when the buyer re-uploads a bill that had been rejected (by the seller OR staff): restarts the stale-bill clock. */
  @Column({ name: 'payment_reuploaded_at', type: 'timestamptz', nullable: true })
  paymentReuploadedAt: Date | null;

  /**
   * R5: Asia/Taipei calendar date (YYYY-MM-DD) on which the seller was last sent
   * the daily "payment proof still waiting" reminder. Claimed atomically so the
   * reminder goes out at most once per order per day.
   */
  @Column({ name: 'stale_bill_reminded_on', type: 'date', nullable: true })
  staleBillRemindedOn: string | null;

  /** Set when paid fulfillment is escalated for no shipment progress. */
  @Column({
    name: 'fulfillment_escalated_at',
    type: 'timestamptz',
    nullable: true,
  })
  fulfillmentEscalatedAt: Date | null;

  @Column({ name: 'delivered_at', type: 'timestamptz', nullable: true })
  deliveredAt: Date | null;

  /**
   * Set when sales volume is confirmed for commission + settlement:
   * paid + delivered + RMA window expired + no active RMA.
   */
  @Index()
  @Column({ name: 'sales_eligible_at', type: 'timestamptz', nullable: true })
  salesEligibleAt: Date | null;

  /** BUG-002: when the referral of this order was handled; null once eligible = still to be (re)tried. */
  @Column({ name: 'referral_checked_at', type: 'timestamptz', nullable: true, select: false })
  referralCheckedAt?: Date | null;

  /** Last failed retry of that referral: those go to the back of the queue. */
  @Column({ name: 'referral_retry_at', type: 'timestamptz', nullable: true, select: false })
  referralRetryAt?: Date | null;

  /** C1-1: sales_eligible_at as it was when a full refund cleared it (finds the commission period afterwards). */
  @Column({ name: 'sales_eligible_before_refund_at', type: 'timestamptz', nullable: true })
  salesEligibleBeforeRefundAt: Date | null;

  /** C1-1: refunded cents whose commission reversal is fully applied (bigint arrives as a string). */
  @Column({ name: 'commission_refund_applied_cents', type: 'bigint', default: 0 })
  commissionRefundAppliedCents: string;

  /** C1-1: when the hourly sweep last tried this order (NULL = never / re-queued). */
  @Column({ name: 'commission_refund_attempt_at', type: 'timestamptz', nullable: true })
  commissionRefundAttemptAt: Date | null;

  /**
   * True when this order is the buyer's joining (first qualifying) order for Referral.
   * Set once in a transaction when eligibility is decided; never flipped back to true.
   */
  @Column({ name: 'is_joining', type: 'boolean', default: false })
  isJoining: boolean;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note: string | null;

  /** MQ-01: completion date typed by the admin (00:00 Asia/Taipei). NULL = not a manual order. */
  @Column({ name: 'manual_completed_at', type: 'timestamptz', nullable: true })
  manualCompletedAt: Date | null;

  /** MQ-01: when a manual order was actually marked DELIVERED (closed figures older than this do not take it). */
  @Column({ name: 'manual_recorded_at', type: 'timestamptz', nullable: true })
  manualRecordedAt: Date | null;

  /** MQ-01: internal, never sent to the buyer. */
  @Column({ name: 'manual_reason', type: 'varchar', length: 500, nullable: true })
  manualReason: string | null;

  @Column({ name: 'manual_created_by', type: 'uuid', nullable: true })
  manualCreatedBy: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
