import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import {
  CommissionLedgerStatus,
  CommissionType,
} from '../../../common/constants/commission.constants';

@Entity({ name: 'commission_ledger' })
export class CommissionLedger {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ type: 'varchar', length: 16 })
  type: CommissionType;

  @Index()
  @Column({ name: 'beneficiary_user_id', type: 'uuid' })
  beneficiaryUserId: string;

  @Column({ name: 'beneficiary_rank', type: 'smallint' })
  beneficiaryRank: number;

  @Column({ name: 'source_order_id', type: 'uuid', nullable: true })
  sourceOrderId: string | null;

  @Column({ name: 'source_buyer_id', type: 'uuid', nullable: true })
  sourceBuyerId: string | null;

  @Column({ name: 'branch_root_user_id', type: 'uuid', nullable: true })
  branchRootUserId: string | null;

  /** Month `YYYY-MM` or quarter `YYYYQn` (both fit varchar(7)). */
  @Column({
    name: 'period_year_month',
    type: 'varchar',
    length: 7,
    nullable: true,
  })
  periodYearMonth: string | null;

  @Column({ name: 'base_amount', type: 'numeric', precision: 14, scale: 2 })
  baseAmount: string;

  @Column({ name: 'rate_percent', type: 'numeric', precision: 8, scale: 4 })
  ratePercent: string;

  @Column({ name: 'payout_amount', type: 'numeric', precision: 14, scale: 2 })
  payoutAmount: string;

  @Index()
  @Column({
    type: 'varchar',
    length: 16,
    default: CommissionLedgerStatus.PENDING,
  })
  status: CommissionLedgerStatus;

  @Column({ name: 'wallet_tx_id', type: 'uuid', nullable: true })
  walletTxId: string | null;

  @Index({ unique: true })
  @Column({ name: 'idempotency_key', type: 'varchar', length: 128 })
  idempotencyKey: string;

  @Column({ type: 'jsonb', nullable: true })
  meta: Record<string, unknown> | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'credited_at', type: 'timestamptz', nullable: true })
  creditedAt: Date | null;
}
