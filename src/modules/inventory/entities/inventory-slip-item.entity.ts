import {
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

@Entity({ name: 'inventory_slip_items' })
@Index(['slipId', 'sku'], { unique: true })
export class InventorySlipItem {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ name: 'slip_id', type: 'uuid' })
  slipId: string;

  @Column({ type: 'varchar', length: 64 })
  sku: string;

  @Column({ type: 'int' })
  quantity: number;

  /**
   * Unit cost for this line (per unit). Typical on IN / ADJUST_IN.
   * Snapshot for the movement — not the same as variant.costPrice history.
   */
  @Column({
    name: 'unit_cost',
    type: 'numeric',
    precision: 12,
    scale: 2,
    nullable: true,
  })
  unitCost: string | null;
}
