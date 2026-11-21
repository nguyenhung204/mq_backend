import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import {
  WalletTxDirection,
  WalletTxReason,
} from '../../../common/constants/wallet.constants';

/** C5: the database itself allows ONE dividend credit per settlement item (partial unique index; created by the C5 migration too) */
@Index('uq_wallet_transactions_dividend_ref', ['refType', 'refId'], { unique: true, where: `"reason" = 'DIVIDEND'` })
@Entity({ name: 'wallet_transactions' })
export class WalletTransaction {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ name: 'wallet_id', type: 'uuid' })
  walletId: string;

  @Index()
  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  @Column({ type: 'varchar', length: 8 })
  direction: WalletTxDirection;

  @Column({ type: 'varchar', length: 32 })
  reason: WalletTxReason;

  @Column({ type: 'numeric', precision: 14, scale: 2 })
  amount: string;

  @Column({ name: 'available_after', type: 'numeric', precision: 14, scale: 2 })
  availableAfter: string;

  @Column({ name: 'frozen_after', type: 'numeric', precision: 14, scale: 2 })
  frozenAfter: string;

  @Column({ name: 'counterparty_user_id', type: 'uuid', nullable: true })
  counterpartyUserId: string | null;

  @Column({ name: 'ref_type', type: 'varchar', length: 64, nullable: true })
  refType: string | null;

  @Column({ name: 'ref_id', type: 'uuid', nullable: true })
  refId: string | null;

  @Column({ type: 'jsonb', nullable: true })
  meta: Record<string, unknown> | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
