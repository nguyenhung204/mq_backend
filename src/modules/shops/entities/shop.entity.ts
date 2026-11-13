import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { createBankInfoTransformer } from '../../../common/crypto/bank-info-cipher';
import { ShopStatus } from '../../../common/constants/shop-status';

@Entity({ name: 'shops' })
@Index('uq_shops_tax_country', ['taxId', 'countryCode'], { unique: true })
export class Shop {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index({ unique: true })
  @Column({ name: 'owner_id', type: 'uuid' })
  ownerId: string;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 100 })
  name: string;

  @Column({ name: 'tax_id', type: 'varchar', length: 15 })
  taxId: string;

  @Column({ name: 'country_code', type: 'varchar', length: 2 })
  countryCode: string;

  @Column({ name: 'document_url', type: 'varchar', length: 2048 })
  documentUrl: string;

  @Column({ name: 'logo_url', type: 'varchar', length: 2048, nullable: true })
  logoUrl: string | null;

  @Column({ name: 'banner_url', type: 'varchar', length: 2048, nullable: true })
  bannerUrl: string | null;

  @Column({ type: 'varchar', length: 20, default: ShopStatus.PENDING })
  status: ShopStatus;

  @Column({
    name: 'rejection_reason',
    type: 'varchar',
    length: 150,
    nullable: true,
  })
  rejectionReason: string | null;

  @Column({ name: 'violation_flag', type: 'boolean', default: false })
  violationFlag: boolean;

  @Column({ name: 'is_suspended', type: 'boolean', default: false })
  isSuspended: boolean;

  @Column({
    name: 'bank_info',
    type: 'jsonb',
    nullable: true,
    transformer: createBankInfoTransformer('shops.bank_info'),
  })
  bankInfo: {
    bankName: string;
    accountNumber: string;
    accountName: string;
    /** Optional payment QR image URL for buyer checkout. */
    qrUrl?: string | null;
  } | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
