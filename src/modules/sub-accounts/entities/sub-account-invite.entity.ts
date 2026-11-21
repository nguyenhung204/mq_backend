import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

export const SUB_ACCOUNT_INVITE_STATUSES = ['PENDING', 'USED', 'REVOKED'] as const;
export type SubAccountInviteStatus = (typeof SUB_ACCOUNT_INVITE_STATUSES)[number];

/**
 * C4-3(c): a one-time, expiring invite to become a sub-account of `parentId`. Only the sha256 of the token is stored
 * (the token itself is shown to the owner once). Expiry is read from `expires_at` (no status flip needed). The parent FK
 * lives in the migration (no TypeORM relation, like the C3a region FKs).
 */
@Entity({ name: 'sub_account_invites' })
@Check('chk_sub_account_invites_status', `"status" IN ('PENDING', 'USED', 'REVOKED')`)
@Index('idx_sub_account_invites_parent_status', ['parentId', 'status'])
export class SubAccountInvite {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'pk_sub_account_invites' })
  id: string;

  @Column({ name: 'parent_id', type: 'uuid' })
  parentId: string;

  @Index('uq_sub_account_invites_token_hash', { unique: true })
  @Column({ name: 'token_hash', type: 'varchar', length: 64 })
  tokenHash: string;

  /** Who created it: the owner, or (never for invites in C4) a staff member. */
  @Column({ name: 'created_by', type: 'uuid' })
  createdBy: string;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt: Date;

  @Column({ type: 'varchar', length: 16, default: 'PENDING' })
  status: SubAccountInviteStatus;

  @Column({ name: 'used_by_user_id', type: 'uuid', nullable: true })
  usedByUserId: string | null;

  @Column({ name: 'used_at', type: 'timestamptz', nullable: true })
  usedAt: Date | null;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
