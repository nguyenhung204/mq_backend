import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { ORDER_CURRENCY_USD } from '../../../common/constants/order.constants';
import { SettlementStatus } from '../../../common/constants/settlement-status';

@Entity({ name: 'seller_settlements' })
export class SellerSettlement {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ name: 'shop_id', type: 'uuid' })
  shopId: string;

  @Index({ unique: true })
  @Column({ name: 'order_id', type: 'uuid' })
  orderId: string;

  @Column({ type: 'numeric', precision: 12, scale: 2 })
  amount: string;

  @Column({ type: 'varchar', length: 3, default: ORDER_CURRENCY_USD })
  currency: string;

  @Column({
    type: 'varchar',
    length: 32,
    default: SettlementStatus.PENDING_RECONCILE,
  })
  status: SettlementStatus;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
