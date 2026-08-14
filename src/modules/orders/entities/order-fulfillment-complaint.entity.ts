import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export enum OrderFulfillmentComplaintStatus {
  OPEN = 'OPEN',
  RESOLVED = 'RESOLVED',
}

@Entity({ name: 'order_fulfillment_complaints' })
export class OrderFulfillmentComplaint {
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

  @Column({ type: 'varchar', length: 500 })
  reason: string;

  @Index()
  @Column({
    type: 'varchar',
    length: 20,
    default: OrderFulfillmentComplaintStatus.OPEN,
  })
  status: OrderFulfillmentComplaintStatus;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
