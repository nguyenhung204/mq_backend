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

  /** Gallery filled via multipart upload endpoints (avatar-style). */
  @Column({ type: 'simple-json', default: '[]' })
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

  /** Country codes where this product is visible for browsing. */
  @Column({
    name: 'country_codes',
    type: 'varchar',
    array: true,
    default: () => "ARRAY['VN']::varchar[]",
  })
  countryCodes: string[];

  /** Denormalized average of VISIBLE reviews only. */
  @Column({
    name: 'rating_avg',
    type: 'numeric',
    precision: 3,
    scale: 2,
    default: 0,
  })
  ratingAvg: string;

  /** Count of VISIBLE reviews only. */
  @Column({ name: 'review_count', type: 'int', default: 0 })
  reviewCount: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
