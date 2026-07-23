import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity({ name: 'inventory_variants' })
@Index('uq_variants_shop_sku', ['shopId', 'sku'], { unique: true })
export class Variant {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ name: 'shop_id', type: 'uuid' })
  shopId: string;

  @Index()
  @Column({ name: 'product_id', type: 'uuid' })
  productId: string;

  @Column({ type: 'varchar', length: 64 })
  sku: string;

  @Column({ name: 'available_stock', type: 'int', default: 0 })
  availableStock: number;

  /** Held for open orders (not sellable on listing). */
  @Column({ name: 'reserved_stock', type: 'int', default: 0 })
  reservedStock: number;

  /** Sell price for this SKU (source of truth for listing / checkout). */
  @Column({ name: 'selling_price', type: 'numeric', precision: 12, scale: 2 })
  sellingPrice: string;

  /** e.g. { size: "M", color: "black" } */
  @Column({ type: 'simple-json', nullable: true })
  options: Record<string, string> | null;

  /** Optional gallery; FE falls back to product.images when empty. */
  @Column({ type: 'simple-json', default: '[]' })
  images: string[];

  /** Optional purchase/cost price for inventory reporting (current on SKU). */
  @Column({
    name: 'cost_price',
    type: 'numeric',
    precision: 12,
    scale: 2,
    nullable: true,
  })
  costPrice: string | null;

  @Column({ name: 'is_enrollment_package', type: 'boolean', default: false })
  isEnrollmentPackage: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
