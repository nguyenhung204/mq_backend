import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { InventorySlipType } from '../../../common/constants/inventory-slip-type';

@Entity({ name: 'stock_ledger' })
export class StockLedger {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ name: 'slip_id', type: 'uuid' })
  slipId: string;

  @Index()
  @Column({ name: 'slip_item_id', type: 'uuid' })
  slipItemId: string;

  @Index()
  @Column({ name: 'shop_id', type: 'uuid' })
  shopId: string;

  @Index()
  @Column({ name: 'warehouse_id', type: 'uuid' })
  warehouseId: string;

  @Index()
  @Column({ type: 'varchar', length: 64 })
  sku: string;

  @Column({ type: 'varchar', length: 20 })
  type: InventorySlipType;

  @Column({ type: 'int' })
  quantity: number;

  @Column({ name: 'quantity_before', type: 'int' })
  quantityBefore: number;

  @Column({ name: 'quantity_after', type: 'int' })
  quantityAfter: number;

  @CreateDateColumn({ name: 'recorded_at', type: 'timestamptz' })
  recordedAt: Date;
}
