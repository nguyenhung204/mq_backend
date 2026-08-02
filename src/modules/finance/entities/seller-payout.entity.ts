import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { ORDER_CURRENCY_TWD } from '../../../common/constants/order.constants';
import { PayoutStatus } from '../../../common/constants/payout-status';

@Entity({ name: 'seller_payouts' })
export class SellerPayout {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ name: 'shop_id', type: 'uuid' })
  shopId: string;

  @Column({ name: 'period_start', type: 'timestamptz' })
  periodStart: Date;

  @Column({ name: 'period_end', type: 'timestamptz' })
  periodEnd: Date;

  @Column({ name: 'gross_revenue', type: 'numeric', precision: 14, scale: 2 })
  grossRevenue: string;

  @Column({ name: 'platform_fee', type: 'numeric', precision: 14, scale: 2 })
  platformFee: string;

  @Column({ name: 'shipping_fee', type: 'numeric', precision: 14, scale: 2 })
  shippingFee: string;

  @Column({ name: 'net_amount', type: 'numeric', precision: 14, scale: 2 })
  netAmount: string;

  @Column({ type: 'varchar', length: 3, default: ORDER_CURRENCY_TWD })
  currency: string;

  @Index()
  @Column({ type: 'varchar', length: 20, default: PayoutStatus.PENDING })
  status: PayoutStatus;

  @Column({
    name: 'rejection_reason',
    type: 'varchar',
    length: 500,
    nullable: true,
  })
  rejectionReason: string | null;

  @Column({ name: 'created_by_user_id', type: 'uuid' })
  createdByUserId: string;

  @Column({ name: 'approved_by_user_id', type: 'uuid', nullable: true })
  approvedByUserId: string | null;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt: Date | null;

  @Column({ name: 'gateway_ref', type: 'varchar', length: 120, nullable: true })
  gatewayRef: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
