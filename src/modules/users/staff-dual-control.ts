import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { ForbiddenActionException } from '../../common/errors/domain.exceptions';
import { User } from './entities/user.entity';

export function actorIsSuperAdmin(roles: UserRole[]): boolean {
  return roles.includes(UserRole.SUPER_ADMIN);
}

/** Admin (non-SA) must not assign SUPER_ADMIN. */
export function assertNoPrivilegeEscalation(
  actorRoles: UserRole[],
  targetRoles: UserRole[],
): void {
  if (actorIsSuperAdmin(actorRoles)) return;
  if (targetRoles.includes(UserRole.SUPER_ADMIN)) {
    throw new ForbiddenActionException(
      'Admin cannot assign SUPER_ADMIN privileges',
    );
  }
}

export function applyPendingApproval(user: User, pendingRoles: UserRole[]): void {
  user.pendingRoles = [...new Set(pendingRoles)];
  user.status = UserStatus.PENDING;
}

export function applyRolesImmediately(user: User, roles: UserRole[]): void {
  user.roles = [...new Set(roles)];
  user.pendingRoles = null;
  user.status = UserStatus.ACTIVE;
}

/**
 * Approve pending roles. Returns false if nothing to approve.
 */
export function approvePendingRoles(user: User): boolean {
  if (!user.pendingRoles?.length) {
    return false;
  }
  user.roles = [...new Set(user.pendingRoles)];
  user.pendingRoles = null;
  user.status = UserStatus.ACTIVE;
  return true;
}

/**
 * Reject pending change. Never-activated (empty roles) → mark for delete.
 * Returns 'delete' | 'restore'.
 */
export function rejectPendingRoles(user: User): 'delete' | 'restore' {
  const neverActivated = !user.roles.length;
  user.pendingRoles = null;
  if (neverActivated) {
    user.status = UserStatus.DELETED;
    return 'delete';
  }
  user.status = UserStatus.ACTIVE;
  return 'restore';
}
