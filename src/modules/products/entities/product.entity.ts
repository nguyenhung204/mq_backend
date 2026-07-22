import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { ProductStatus } from '../../../common/constants/product-status';

@Entity({ name: 'products' })
@Index('uq_products_shop_sku', ['shopId', 'sku'], {
  unique: true,
  where: '"sku" IS NOT NULL',
})
export class Product {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ name: 'shop_id', type: 'uuid' })
  shopId: string;

  @Column({ type: 'varchar', length: 200 })
  title: string;

  @Column({ type: 'text' })
  description: string;

  @Index()
  @Column({ name: 'category_id', type: 'varchar', length: 80 })
  categoryId: string;

  @Column({ type: 'numeric', precision: 12, scale: 2 })
  price: string;

  @Column({ type: 'int', default: 0 })
  stock: number;

  @Column({ type: 'varchar', length: 64, nullable: true })
  sku: string | null;

  @Column({ type: 'simple-json' })
  images: string[];

  @Column({ type: 'simple-json', nullable: true })
  attributes: Record<string, unknown> | null;

  @Index()
  @Column({ type: 'varchar', length: 20, default: ProductStatus.PENDING })
  status: ProductStatus;

  @Column({
    name: 'rejection_reason',
    type: 'varchar',
    length: 500,
    nullable: true,
  })
  rejectionReason: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
