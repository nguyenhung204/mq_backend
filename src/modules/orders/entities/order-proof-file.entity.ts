import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export enum OrderProofKind {
  PAYMENT = 'PAYMENT',
  PAYMENT_HISTORY = 'PAYMENT_HISTORY',
  RMA_EVIDENCE = 'RMA_EVIDENCE',
  RMA_REFUND = 'RMA_REFUND',
}

@Entity({ name: 'order_proof_files' })
@Index('idx_order_proof_files_purge', ['purgedAt', 'uploadedAt'])
@Index('idx_order_proof_files_notice30', ['notice30At', 'uploadedAt'])
@Index('idx_order_proof_files_notice45', ['notice45At', 'uploadedAt'])
export class OrderProofFile {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 32 })
  kind: OrderProofKind;

  @Index()
  @Column({ name: 'order_id', type: 'uuid' })
  orderId: string;

  @Index()
  @Column({ name: 'rma_id', type: 'uuid', nullable: true })
  rmaId: string | null;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 2048 })
  url: string;

  @Column({ name: 'uploaded_at', type: 'timestamptz' })
  uploadedAt: Date;

  @Column({ name: 'notice_30_at', type: 'timestamptz', nullable: true })
  notice30At: Date | null;

  @Column({ name: 'notice_45_at', type: 'timestamptz', nullable: true })
  notice45At: Date | null;

  /**
   * R7 (payment kinds only): notice sent 30 days before the deletion day.
   * notice_30_at / notice_45_at above are the legacy upload-based notices and
   * are only used for RMA evidence / refund proofs now.
   */
  @Column({ name: 'notice_before_30d_at', type: 'timestamptz', nullable: true })
  noticeBefore30dAt: Date | null;

  /** R7 (payment kinds only): notice sent 15 days before the deletion day. */
  @Column({ name: 'notice_before_15d_at', type: 'timestamptz', nullable: true })
  noticeBefore15dAt: Date | null;

  @Column({ name: 'purged_at', type: 'timestamptz', nullable: true })
  purgedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
