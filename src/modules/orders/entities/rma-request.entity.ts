import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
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
  @Column({ type: 'varchar', length: 20, default: RmaStatus.PENDING })
  status: RmaStatus;

  @Column({ type: 'text' })
  reason: string;

  @Column({ name: 'evidence_urls', type: 'simple-json', default: '[]' })
  evidenceUrls: string[];

  @Column({ name: 'bank_info', type: 'simple-json' })
  bankInfo: RmaBankInfo;

  @Column({ name: 'reviewer_id', type: 'uuid', nullable: true })
  reviewerId: string | null;

  @Column({ name: 'review_note', type: 'varchar', length: 500, nullable: true })
  reviewNote: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
