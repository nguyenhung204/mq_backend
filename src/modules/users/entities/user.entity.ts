import {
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

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
