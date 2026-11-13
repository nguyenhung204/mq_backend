import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { createBankInfoTransformer } from '../../../common/crypto/bank-info-cipher';
import {
  PayoutRequestStatus,
  WALLET_CURRENCY_PTS,
} from '../../../common/constants/wallet.constants';

export interface PayoutBankInfo {
  bankName: string;
  accountNumber: string;
  accountName: string;
}

@Entity({ name: 'payout_requests' })
export class PayoutRequest {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  @Column({ type: 'numeric', precision: 14, scale: 2 })
  amount: string;

  @Column({ type: 'varchar', length: 3, default: WALLET_CURRENCY_PTS })
  currency: string;

  @Column({
    name: 'fiat_amount',
    type: 'numeric',
    precision: 14,
    scale: 2,
    nullable: true,
  })
  fiatAmount: string | null;

  @Column({ name: 'bank_info', type: 'jsonb', transformer: createBankInfoTransformer('payout_requests.bank_info') })
  bankInfo: PayoutBankInfo;

  @Index()
  @Column({ type: 'varchar', length: 20, default: PayoutRequestStatus.PENDING })
  status: PayoutRequestStatus;

  @Column({
    name: 'rejection_reason',
    type: 'varchar',
    length: 500,
    nullable: true,
  })
  rejectionReason: string | null;

  @Column({ name: 'created_by_pin_verified', type: 'boolean', default: false })
  createdByPinVerified: boolean;

  @Column({ name: 'reviewed_by_user_id', type: 'uuid', nullable: true })
  reviewedByUserId: string | null;

  @Column({ name: 'reviewed_at', type: 'timestamptz', nullable: true })
  reviewedAt: Date | null;

  @Column({ name: 'processed_by_user_id', type: 'uuid', nullable: true })
  processedByUserId: string | null;

  @Column({ name: 'processed_at', type: 'timestamptz', nullable: true })
  processedAt: Date | null;

  @Column({ name: 'gateway_ref', type: 'varchar', length: 128, nullable: true })
  gatewayRef: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
