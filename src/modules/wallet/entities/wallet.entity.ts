import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { WALLET_CURRENCY_PTS } from '../../../common/constants/wallet.constants';

/** M14: mirrors migration 1724500000000 (kept so dev `synchronize` does not drop it). */
@Check(
  'chk_wallets_balances_non_negative',
  '"available_balance" >= 0 AND "frozen_balance" >= 0',
)
@Entity({ name: 'wallets' })
export class Wallet {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index({ unique: true })
  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  @Column({
    name: 'available_balance',
    type: 'numeric',
    precision: 14,
    scale: 2,
    default: 0,
  })
  availableBalance: string;

  @Column({
    name: 'frozen_balance',
    type: 'numeric',
    precision: 14,
    scale: 2,
    default: 0,
  })
  frozenBalance: string;

  @Column({ type: 'varchar', length: 3, default: WALLET_CURRENCY_PTS })
  currency: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
