import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

@Entity({ name: 'warehouses' })
@Index('uq_warehouses_shop_code', ['shopId', 'code'], { unique: true })
export class Warehouse {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ name: 'shop_id', type: 'uuid' })
  shopId: string;

  @Column({ type: 'varchar', length: 32 })
  code: string;

  @Column({ type: 'varchar', length: 200, nullable: true })
  address: string | null;

  @Column({ name: 'country_code', type: 'varchar', length: 2, default: 'VN' })
  countryCode: string;

  @Column({ name: 'warehouse_type', type: 'varchar', length: 20, default: 'SHOP' })
  warehouseType: 'SHOP' | 'PLATFORM';

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
