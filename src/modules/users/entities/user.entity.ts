import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { UserRole } from '../../../common/constants/user-role';
import { UserStatus } from '../../../common/constants/user-status';

@Entity({ name: 'users' })
@Index('idx_users_pending_activation_created', ['createdAt'], { where: `"status" = 'PENDING_ACTIVATION'` })
@Check('chk_users_not_own_parent', `"parent_account_id" IS NULL OR "parent_account_id" <> "id"`)
@Check('chk_users_sub_account_count', `"sub_account_count" >= 0`)
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 320 })
  email: string;

  @Column({ name: 'password_hash', type: 'varchar', length: 255 })
  passwordHash: string;

  @Column({ name: 'full_name', type: 'varchar', length: 200, nullable: true })
  fullName: string | null;

  @Column({ name: 'avatar_url', type: 'varchar', length: 2048, nullable: true })
  avatarUrl: string | null;

  @Column({ type: 'varchar', length: 20, default: UserStatus.ACTIVE })
  status: UserStatus;

  @Column({ type: 'simple-array' })
  roles: UserRole[];

  /**
   * Proposed roles while status is PENDING (dual-control role assignment).
   * Cleared on approve/reject. Null when no pending change.
   */
  @Column({
    name: 'pending_roles',
    type: 'simple-array',
    nullable: true,
  })
  pendingRoles: UserRole[] | null;

  /**
   * Shop this staff member works for (WAREHOUSE / CS / ACCOUNTANT).
   * Null for buyers, sellers (owner via shops.owner_id), and platform admins.
   */
  @Index()
  @Column({ name: 'shop_id', type: 'uuid', nullable: true })
  shopId: string | null;

  /** Direct MLM upline (F1 of this user). */
  @Index()
  @Column({ name: 'referrer_id', type: 'uuid', nullable: true })
  referrerId: string | null;

  @Index({ unique: true })
  @Column({ name: 'referral_code', type: 'varchar', length: 16, nullable: true })
  referralCode: string | null;

  @Column({ name: 'wallet_pin_hash', type: 'varchar', length: 255, nullable: true })
  walletPinHash: string | null;

  /** MLM rank 0 = Seller/Buyer chưa NPP; 1–10 theo mlm_rank_configs. */
  @Column({ name: 'mlm_rank', type: 'smallint', default: 0 })
  mlmRank: number;

  /**
   * Optional per-user referral rate override as percent (e.g. 7.5000 = 7.5%).
   * Null → use rank default. Capped at 10% when applied.
   */
  @Column({
    name: 'referral_rate_override',
    type: 'decimal',
    precision: 7,
    scale: 4,
    nullable: true,
  })
  referralRateOverride: string | null;

  @Column({
    name: 'consecutive_qualifying_months',
    type: 'int',
    default: 0,
  })
  consecutiveQualifyingMonths: number;

  /**
   * Last calendar month (GMT+8 `YYYY-MM`) that counted toward loyalty streak.
   * Used to make monthly job idempotent and to reset on gaps.
   */
  @Column({
    name: 'last_loyalty_qualified_month',
    type: 'varchar',
    length: 7,
    nullable: true,
  })
  lastLoyaltyQualifiedMonth: string | null;

  /** First joining order id for referral gate (one per buyer). */
  @Index({ unique: true })
  @Column({ name: 'joining_order_id', type: 'uuid', nullable: true })
  joiningOrderId: string | null;

  /**
   * C3a: the region the user has CHOSEN now (FK regions.code in the migration; changeable, each change audited).
   * `update: false`: an entity save() never writes this column, so a stale whole-entity save (status / role / profile
   * edits) cannot revert a region the user changed meanwhile. The ONLY writer is UsersRepository.changeRegion (raw UPDATE).
   */
  @Column({ name: 'region_code', type: 'varchar', length: 8, default: 'TW', update: false })
  regionCode: string;

  /**
   * C4: the account that owns this sub-account (NULL = a normal / root account). Written at creation only (DB trigger
   * refuses a change); `update: false` so no entity save can write it. For a sub-account referrer_id = parent_account_id.
   */
  @Index('idx_users_parent_account_id', { where: '"parent_account_id" IS NOT NULL' })
  @Column({ name: 'parent_account_id', type: 'uuid', nullable: true, update: false })
  parentAccountId: string | null;

  /**
   * C4: top of the parent chain (the row itself when it has no parent; NULL only on rows inserted without the migration's
   * trigger, read it as COALESCE(root_account_id, id)). Immutable.
   */
  @Index('idx_users_root_account_id')
  @Column({ name: 'root_account_id', type: 'uuid', nullable: true, update: false })
  rootAccountId: string | null;

  /**
   * C4: live direct sub-accounts. Counter pattern: changed ONLY by conditional UPDATEs under the parent row lock
   * (SubAccountsService / the delete paths). `update: false` so a stale whole-entity save can never write it back.
   */
  @Column({ name: 'sub_account_count', type: 'int', default: 0, update: false })
  subAccountCount: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
