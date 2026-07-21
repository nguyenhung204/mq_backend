import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { InventorySlipStatus } from '../../../common/constants/inventory-slip-status';
import { InventorySlipType } from '../../../common/constants/inventory-slip-type';

@Entity({ name: 'inventory_slips' })
export class InventorySlip {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ name: 'shop_id', type: 'uuid' })
  shopId: string;

  @Index()
  @Column({ type: 'varchar', length: 64 })
  sku: string;

  @Column({ type: 'varchar', length: 20 })
  type: InventorySlipType;

  @Column({ type: 'int' })
  quantity: number;

  @Index()
  @Column({
    type: 'varchar',
    length: 20,
    default: InventorySlipStatus.PENDING,
  })
  status: InventorySlipStatus;

  @Column({ name: 'warehouse_code', type: 'varchar', length: 32, nullable: true })
  warehouseCode: string | null;

  @Column({ name: 'location_note', type: 'varchar', length: 300, nullable: true })
  locationNote: string | null;

  @Column({ name: 'processed_at', type: 'timestamptz', nullable: true })
  processedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
