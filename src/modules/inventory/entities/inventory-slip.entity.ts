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
@Index(['shopId', 'code'], { unique: true })
export class InventorySlip {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** Human-readable slip code, unique within shop (e.g. PN-20260722-A1B2). */
  @Column({ type: 'varchar', length: 32 })
  code: string;

  @Index()
  @Column({ name: 'shop_id', type: 'uuid' })
  shopId: string;

  @Column({ type: 'varchar', length: 20 })
  type: InventorySlipType;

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

  @Column({ name: 'created_by_user_id', type: 'uuid' })
  createdByUserId: string;

  @Column({ name: 'processed_at', type: 'timestamptz', nullable: true })
  processedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
