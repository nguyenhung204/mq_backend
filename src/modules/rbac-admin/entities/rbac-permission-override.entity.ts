import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Permission, PermissionScope } from '../../../common/constants/permissions';
import { UserRole } from '../../../common/constants/user-role';

/**
 * Runtime override for a single role × permission cell.
 * Cells not present fall back to ROLE_PERMISSION_MATRIX defaults.
 */
@Entity({ name: 'rbac_permission_overrides' })
@Index('uq_rbac_permission_overrides_role_perm', ['role', 'permission'], {
  unique: true,
})
export class RbacPermissionOverride {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ type: 'varchar', length: 32 })
  role: UserRole;

  @Index()
  @Column({ type: 'varchar', length: 64 })
  permission: Permission;

  @Column({ type: 'varchar', length: 16 })
  scope: PermissionScope;

  @Column({ name: 'updated_by_user_id', type: 'uuid' })
  updatedByUserId: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
