import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { FinanceConfigStatus } from '../../../common/constants/finance-config-status';

@Entity({ name: 'finance_configs' })
export class FinanceConfig {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** Platform fee % applied on seller payouts (e.g. "5.00"). */
  @Column({
    name: 'platform_fee_percent',
    type: 'numeric',
    precision: 8,
    scale: 4,
  })
  platformFeePercent: string;

  /** Default MLM commission % (module 010 reads this). */
  @Column({
    name: 'commission_percent',
    type: 'numeric',
    precision: 8,
    scale: 4,
  })
  commissionPercent: string;

  /** USD value of 1 wallet point. Default 0.99999; Super Admin may change. */
  @Column({
    name: 'point_usd_value',
    type: 'numeric',
    precision: 18,
    scale: 8,
    default: '0.99999',
  })
  pointUsdValue: string;

  @Column({ name: 'gateway_name', type: 'varchar', length: 80, nullable: true })
  gatewayName: string | null;

  @Column({ name: 'api_key_enc', type: 'text', nullable: true })
  apiKeyEnc: string | null;

  @Column({ name: 'secret_key_enc', type: 'text', nullable: true })
  secretKeyEnc: string | null;

  @Index()
  @Column({
    type: 'varchar',
    length: 32,
    default: FinanceConfigStatus.PENDING_APPROVAL,
  })
  status: FinanceConfigStatus;

  @Column({
    name: 'rejection_reason',
    type: 'varchar',
    length: 500,
    nullable: true,
  })
  rejectionReason: string | null;

  @Column({ name: 'created_by_user_id', type: 'uuid' })
  createdByUserId: string;

  @Column({ name: 'reviewed_by_user_id', type: 'uuid', nullable: true })
  reviewedByUserId: string | null;

  @Column({ name: 'reviewed_at', type: 'timestamptz', nullable: true })
  reviewedAt: Date | null;

  @Column({ name: 'activated_at', type: 'timestamptz', nullable: true })
  activatedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
