import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { ForbiddenActionException } from '../../common/errors/domain.exceptions';
import { User } from './entities/user.entity';
import {
  assertNoPrivilegeEscalation,
  approvePendingRoles,
  applyPendingApproval,
  rejectPendingRoles,
} from './staff-dual-control';

describe('staff-dual-control', () => {
  it('blocks Admin assigning SUPER_ADMIN', () => {
    expect(() =>
      assertNoPrivilegeEscalation([UserRole.ADMIN], [UserRole.SUPER_ADMIN]),
    ).toThrow(ForbiddenActionException);
  });

  it('allows Super Admin assigning SUPER_ADMIN', () => {
    expect(() =>
      assertNoPrivilegeEscalation(
        [UserRole.SUPER_ADMIN],
        [UserRole.SUPER_ADMIN],
      ),
    ).not.toThrow();
  });

  it('approve applies pending roles', () => {
    const user = {
      roles: [UserRole.WAREHOUSE],
      pendingRoles: [UserRole.CS],
      status: UserStatus.PENDING,
    } as unknown as User;
    expect(approvePendingRoles(user)).toBe(true);
    expect(user.roles).toEqual([UserRole.CS]);
    expect(user.pendingRoles).toBeNull();
    expect(user.status).toBe(UserStatus.ACTIVE);
  });

  it('reject deletes never-activated account', () => {
    const user = {
      roles: [],
      pendingRoles: [UserRole.ADMIN],
      status: UserStatus.PENDING,
    } as unknown as User;
    applyPendingApproval(user, [UserRole.ADMIN]);
    expect(rejectPendingRoles(user)).toBe('delete');
    expect(user.status).toBe(UserStatus.DELETED);
  });
});
