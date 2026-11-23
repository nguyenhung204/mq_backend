import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '../../common/constants/user-role';
import { ForbiddenActionException } from '../../common/errors/domain.exceptions';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { clearRuntimePermissionOverrides } from '../../common/rbac/role-permission.matrix';
import { RbacService } from '../../common/rbac/rbac.service';
import { AdminMlmController } from './admin-mlm.controller';

// The late-snapshot flag rides on POST commissions/run-quarterly. This runs the real guard against the real route
// metadata: only SUPER_ADMIN may call it (ACCOUNTANT has APPROVE scope on APPROVE_MLM but the route has no @ApprovalAction).
describe('PermissionsGuard on POST admin/mlm/commissions/run-quarterly', () => {
  const guard = new PermissionsGuard(new Reflector(), new RbacService());
  const ctx = (roles: UserRole[]): ExecutionContext =>
    ({
      getHandler: () => AdminMlmController.prototype.runQuarterly,
      getClass: () => AdminMlmController,
      switchToHttp: () => ({ getRequest: () => ({ method: 'POST', user: { id: 'u1', roles } }) }),
    }) as unknown as ExecutionContext;

  afterEach(() => clearRuntimePermissionOverrides());

  it('allows SUPER_ADMIN', () => {
    expect(guard.canActivate(ctx([UserRole.SUPER_ADMIN]))).toBe(true);
  });

  it.each([UserRole.ACCOUNTANT, UserRole.ADMIN, UserRole.BUYER, UserRole.SELLER])('denies %s', (role) => {
    expect(() => guard.canActivate(ctx([role]))).toThrow(ForbiddenActionException);
  });
});
