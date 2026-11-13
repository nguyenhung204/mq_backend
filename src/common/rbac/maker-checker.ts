import { UserRole } from '../constants/user-role';
import { ForbiddenActionException } from '../errors/domain.exceptions';

/**
 * Maker-checker: the creator of an item may not approve/reject it themselves.
 * SUPER_ADMIN is exempt by product decision; the caller must record the
 * returned `selfApproved` flag in the audit entry.
 */
export function assertMakerChecker(
  actor: { id: string; roles: UserRole[] },
  makerUserId: string | null | undefined,
): { selfApproved: boolean } {
  if (!makerUserId || makerUserId !== actor.id) {
    return { selfApproved: false };
  }
  if (actor.roles.includes(UserRole.SUPER_ADMIN)) {
    return { selfApproved: true };
  }
  throw new ForbiddenActionException(
    'You cannot approve or reject an item you created',
  );
}
