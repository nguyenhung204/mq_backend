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

  @Column({ type: 'varchar', length: 64 })
  sku: string;

  @Column({ name: 'available_stock', type: 'int', default: 0 })
  availableStock: number;

  @Column({
    name: 'unit_price',
    type: 'numeric',
    precision: 12,
    scale: 2,
    nullable: true,
  })
  unitPrice: string | null;

  @Column({ name: 'is_enrollment_package', type: 'boolean', default: false })
  isEnrollmentPackage: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
