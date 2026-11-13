import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { createBankInfoTransformer } from '../../../common/crypto/bank-info-cipher';
import { RmaStatus } from '../../../common/constants/rma-status';

export type RmaBankInfo = {
  bankName: string;
  accountNumber: string;
  accountName: string;
};

@Entity({ name: 'rma_requests' })
export class RmaRequest {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ name: 'order_id', type: 'uuid' })
  orderId: string;

  @Index()
  @Column({ name: 'buyer_id', type: 'uuid' })
  buyerId: string;

  @Index()
  @Column({ name: 'shop_id', type: 'uuid' })
  shopId: string;

  @Index()
  @Column({ type: 'varchar', length: 32, default: RmaStatus.REQUESTED })
  status: RmaStatus;

  @Column({ type: 'text' })
  reason: string;

  @Column({ name: 'evidence_urls', type: 'simple-json', default: '[]' })
  evidenceUrls: string[];

  @Column({ name: 'evidence_purged_count', type: 'int', default: 0 })
  evidencePurgedCount: number;

  @Column({
    name: 'bank_info',
    type: 'simple-json',
    transformer: createBankInfoTransformer('rma_requests.bank_info'),
  })
  bankInfo: RmaBankInfo;

  /**
   * S3: amount the seller owes the buyer for this RMA. Record only, no wallet
   * movement. Set from orders.total / orders.currency when the RMA is approved
   * (NULL on rows approved before this column existed until refund-sent).
   */
  @Column({
    name: 'refund_amount',
    type: 'numeric',
    precision: 14,
    scale: 2,
    nullable: true,
  })
  refundAmount: string | null;

  @Column({ name: 'refund_currency', type: 'varchar', length: 8, nullable: true })
  refundCurrency: string | null;

  @Column({ name: 'reviewer_id', type: 'uuid', nullable: true })
  reviewerId: string | null;

  @Column({ name: 'review_note', type: 'varchar', length: 500, nullable: true })
  reviewNote: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt: Date | null;

  @Column({
    name: 'return_tracking_code',
    type: 'varchar',
    length: 120,
    nullable: true,
  })
  returnTrackingCode: string | null;

  @Column({
    name: 'return_carrier',
    type: 'varchar',
    length: 120,
    nullable: true,
  })
  returnCarrier: string | null;

  @Column({ name: 'return_shipped_at', type: 'timestamptz', nullable: true })
  returnShippedAt: Date | null;

  @Column({ name: 'return_received_at', type: 'timestamptz', nullable: true })
  returnReceivedAt: Date | null;

  @Column({
    name: 'inspection_note',
    type: 'varchar',
    length: 500,
    nullable: true,
  })
  inspectionNote: string | null;

  @Column({
    name: 'dispute_reason',
    type: 'varchar',
    length: 500,
    nullable: true,
  })
  disputeReason: string | null;

  @Column({ name: 'disputed_at', type: 'timestamptz', nullable: true })
  disputedAt: Date | null;

  /** Reset on every status transition — used for SLA clocks. */
  @Index()
  @Column({
    name: 'status_changed_at',
    type: 'timestamptz',
    default: () => 'CURRENT_TIMESTAMP',
  })
  statusChangedAt: Date;

  @Column({ name: 'escalated_at', type: 'timestamptz', nullable: true })
  escalatedAt: Date | null;

  /** Seller bank-transfer proof for off-platform refund. */
  @Column({ name: 'refund_proof_url', type: 'varchar', length: 500, nullable: true })
  refundProofUrl: string | null;

  @Column({ name: 'refund_proof_uploaded_at', type: 'timestamptz', nullable: true })
  refundProofUploadedAt: Date | null;

  @Column({ name: 'refund_proof_purged_at', type: 'timestamptz', nullable: true })
  refundProofPurgedAt: Date | null;

  /** Seller → buyer: ship rejected goods back after uphold / no-dispute close. */
  @Column({
    name: 'goods_return_tracking_code',
    type: 'varchar',
    length: 120,
    nullable: true,
  })
  goodsReturnTrackingCode: string | null;

  @Column({
    name: 'goods_return_carrier',
    type: 'varchar',
    length: 120,
    nullable: true,
  })
  goodsReturnCarrier: string | null;

  @Column({ name: 'goods_return_shipped_at', type: 'timestamptz', nullable: true })
  goodsReturnShippedAt: Date | null;

  @Column({
    name: 'goods_return_confirmed_at',
    type: 'timestamptz',
    nullable: true,
  })
  goodsReturnConfirmedAt: Date | null;

  /** Buyer reported not received / wrong tracking while GOODS_RETURN_SHIPPED. */
  @Column({
    name: 'goods_return_issue_note',
    type: 'varchar',
    length: 500,
    nullable: true,
  })
  goodsReturnIssueNote: string | null;

  @Column({ name: 'goods_return_issue_at', type: 'timestamptz', nullable: true })
  goodsReturnIssueAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
