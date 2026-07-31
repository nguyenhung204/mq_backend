import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity({ name: 'inventory_transfer_items' })
@Index('uq_transfer_items_transfer_sku', ['transferId', 'sku'], { unique: true })
export class InventoryTransferItem {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ name: 'transfer_id', type: 'uuid' })
  transferId: string;

  @Column({ type: 'varchar', length: 64 })
  sku: string;

  @Column({ type: 'int' })
  quantity: number;

  @Column({ name: 'received_quantity', type: 'int', default: 0 })
  receivedQuantity: number;
}
