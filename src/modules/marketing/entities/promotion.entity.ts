import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { PromotionScope } from '../../../common/constants/promotion-scope';
import { PromotionStatus } from '../../../common/constants/promotion-status';
import { PromotionType } from '../../../common/constants/promotion-type';

@Entity({ name: 'promotions' })
export class Promotion {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** Null for platform-wide admin promotions. */
  @Index()
  @Column({ name: 'shop_id', type: 'uuid', nullable: true })
  shopId: string | null;

  @Index()
  @Column({ name: 'created_by_user_id', type: 'uuid' })
  createdByUserId: string;

  @Column({ type: 'varchar', length: 120 })
  name: string;

  @Column({ type: 'varchar', length: 20 })
  type: PromotionType;

  /**
   * PERCENT: 0–100; FIXED/VOUCHER: money off; FREE_SHIP: unused (stored as 0).
   */
  @Column({ name: 'discount_value', type: 'numeric', precision: 12, scale: 2 })
  discountValue: string;

  /** Required when type = VOUCHER; unique among non-null codes (Postgres allows many NULLs). */
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 40, nullable: true })
  code: string | null;

  @Column({
    type: 'numeric',
    precision: 14,
    scale: 2,
    nullable: true,
  })
  budget: string | null;

  @Column({ name: 'start_at', type: 'timestamptz' })
  startAt: Date;

  @Column({ name: 'end_at', type: 'timestamptz' })
  endAt: Date;

  @Column({ name: 'scope_type', type: 'varchar', length: 20 })
  scopeType: PromotionScope;

  /** SKU codes (variant.sku) targeted by this promo. */
  @Column({ type: 'simple-json', default: '[]' })
  skus: string[];

  /** Category ids targeted by this promo. */
  @Column({ name: 'category_ids', type: 'simple-json', default: '[]' })
  categoryIds: string[];

  @Index()
  @Column({ type: 'varchar', length: 20, default: PromotionStatus.PENDING })
  status: PromotionStatus;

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
