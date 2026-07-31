import {
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * Stock levels per warehouse + variant combination.
 * This is the source of truth for how much stock exists in each warehouse.
 */
@Entity({ name: 'warehouse_inventories' })
@Index('uq_wh_inv_warehouse_variant', ['warehouseId', 'variantId'], {
  unique: true,
})
export class WarehouseInventory {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ name: 'warehouse_id', type: 'uuid' })
  warehouseId: string;

  @Index()
  @Column({ name: 'variant_id', type: 'uuid' })
  variantId: string;

  @Column({ name: 'available_stock', type: 'int', default: 0 })
  availableStock: number;

  /** Held for open orders (not sellable on listing). */
  @Column({ name: 'reserved_stock', type: 'int', default: 0 })
  reservedStock: number;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
