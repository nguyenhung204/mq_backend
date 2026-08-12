import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import {
  FX_BASE_CURRENCY,
  FxRateSource,
} from '../../../common/constants/currency.constants';

@Entity({ name: 'fx_rates' })
@Index(['baseCurrency', 'quoteCurrency', 'effectiveAt'], { unique: true })
export class FxRate {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'base_currency', type: 'varchar', length: 3, default: FX_BASE_CURRENCY })
  baseCurrency: string;

  @Column({ name: 'quote_currency', type: 'varchar', length: 3 })
  quoteCurrency: string;

  /** 1 base (TWD) = rate quote units */
  @Column({ type: 'numeric', precision: 18, scale: 8 })
  rate: string;

  @Index()
  @Column({ name: 'effective_at', type: 'timestamptz' })
  effectiveAt: Date;

  @Column({ type: 'varchar', length: 16, default: 'seed' })
  source: FxRateSource;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
