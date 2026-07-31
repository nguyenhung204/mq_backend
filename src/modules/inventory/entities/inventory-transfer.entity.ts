import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { InventoryTransferStatus } from '../../../common/constants/inventory-transfer-status';

@Entity({ name: 'inventory_transfers' })
export class InventoryTransfer {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 32 })
  code: string;

  @Index()
  @Column({ name: 'from_warehouse_id', type: 'uuid' })
  fromWarehouseId: string;

  @Index()
  @Column({ name: 'to_warehouse_id', type: 'uuid' })
  toWarehouseId: string;

  @Column({ type: 'varchar', length: 20, default: InventoryTransferStatus.PENDING })
  status: InventoryTransferStatus;

  @Column({ name: 'created_by_user_id', type: 'uuid' })
  createdByUserId: string;

  @Column({ name: 'approved_by_user_id', type: 'uuid', nullable: true })
  approvedByUserId: string | null;

  @Column({ name: 'received_by_user_id', type: 'uuid', nullable: true })
  receivedByUserId: string | null;

  @Column({ name: 'shipping_note', type: 'varchar', length: 500, nullable: true })
  shippingNote: string | null;

  @Column({ name: 'processed_at', type: 'timestamptz', nullable: true })
  processedAt: Date | null;

  @Column({ name: 'received_at', type: 'timestamptz', nullable: true })
  receivedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
