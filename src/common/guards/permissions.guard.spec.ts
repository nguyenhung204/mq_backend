import { Controller, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Permission, PermissionScope } from '../constants/permissions';
import { UserRole } from '../constants/user-role';
import {
  ApprovalAction,
  ScopedAdminRoute,
} from '../decorators/approval-action.decorator';
import { RequirePermissions } from '../decorators/require-permissions.decorator';
import { ForbiddenActionException } from '../errors/domain.exceptions';
import {
  clearRuntimePermissionOverrides,
  permissionOverrideKey,
  setRuntimePermissionOverrides,
} from '../rbac/role-permission.matrix';
import { RbacService } from '../rbac/rbac.service';
import { PermissionsGuard } from './permissions.guard';

// Real matrix cells used below:
//   CONFIG_FEE   : ACCOUNTANT=APPROVE  ADMIN=NONE   SUPER_ADMIN=ALL
//   PAYOUT_SELLER: SELLER=SHOP  ACCOUNTANT=APPROVE  ADMIN=APPROVE
//   VIEW_ORDER   : BUYER=SELF   SELLER=SHOP
//   VIEW_MLM_TREE: BUYER=SELF   ACCOUNTANT=ALL
@Controller('admin/dummy')
class AdminDummy {
  @RequirePermissions(Permission.CONFIG_FEE)
  plain() {}

  @RequirePermissions(Permission.CONFIG_FEE)
  @ApprovalAction()
  approval() {}

  @RequirePermissions(Permission.VIEW_ORDER)
  staffRead() {}

  @RequirePermissions(Permission.VIEW_ORDER)
  @ScopedAdminRoute()
  scopedRead() {}

  @RequirePermissions(Permission.PAYOUT_SELLER, Permission.CONFIG_FEE)
  @ApprovalAction()
  coRequired() {}

  noPermission() {}
}

@Controller('orders')
class PublicDummy {
  @RequirePermissions(Permission.VIEW_ORDER)
  read() {}
}

@Controller('admin/classmarked')
@ApprovalAction()
@RequirePermissions(Permission.CONFIG_FEE)
class ClassMarkedDummy {
  anyWrite() {}
}

describe('PermissionsGuard', () => {
  const guard = new PermissionsGuard(new Reflector(), new RbacService());

  const ctx = (
    cls: new () => object,
    handler: string,
    method: string,
    roles?: UserRole[],
  ): ExecutionContext =>
    ({
      getHandler: () => (cls.prototype as Record<string, () => void>)[handler],
      getClass: () => cls,
      switchToHttp: () => ({
        getRequest: () => ({
          method,
          user: roles ? { id: 'u1', roles } : undefined,
        }),
      }),
    }) as unknown as ExecutionContext;

  const allowed = (
    cls: new () => object,
    handler: string,
    method: string,
    roles?: UserRole[],
  ) => guard.canActivate(ctx(cls, handler, method, roles));
  const denied = (
    cls: new () => object,
    handler: string,
    method: string,
    roles?: UserRole[],
  ) =>
    expect(() => guard.canActivate(ctx(cls, handler, method, roles))).toThrow(
      ForbiddenActionException,
    );

  afterEach(() => clearRuntimePermissionOverrides());

  describe('APPROVE scope (AC-G1)', () => {
    const ACC = [UserRole.ACCOUNTANT];

    it.each(['GET', 'HEAD'])('allows %s without a marker', (m) => {
      expect(allowed(AdminDummy, 'plain', m, ACC)).toBe(true);
    });

    it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
      'denies %s on an unmarked handler',
      (m) => denied(AdminDummy, 'plain', m, ACC),
    );

    it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
      'allows %s on an @ApprovalAction handler',
      (m) => {
        expect(allowed(AdminDummy, 'approval', m, ACC)).toBe(true);
      },
    );

    it('honours a class-level @ApprovalAction marker', () => {
      expect(allowed(ClassMarkedDummy, 'anyWrite', 'POST', ACC)).toBe(true);
    });

    it('the marker never widens NONE: ADMIN (CONFIG_FEE=NONE) is denied', () => {
      denied(AdminDummy, 'approval', 'POST', [UserRole.ADMIN]);
      denied(AdminDummy, 'approval', 'GET', [UserRole.ADMIN]);
    });

    it('with several permissions every one must pass (co-requirement excludes ADMIN)', () => {
      expect(allowed(AdminDummy, 'coRequired', 'POST', ACC)).toBe(true);
      denied(AdminDummy, 'coRequired', 'POST', [UserRole.ADMIN]); // CONFIG_FEE NONE
      denied(AdminDummy, 'coRequired', 'POST', [UserRole.SELLER]); // CONFIG_FEE NONE
      expect(
        allowed(AdminDummy, 'coRequired', 'POST', [UserRole.SUPER_ADMIN]),
      ).toBe(true);
    });

    it('ALL scope writes on unmarked handlers (SUPER_ADMIN keeps full access)', () => {
      expect(
        allowed(AdminDummy, 'plain', 'POST', [UserRole.SUPER_ADMIN]),
      ).toBe(true);
    });

    it('a runtime override that downgrades ALL to APPROVE blocks direct writes', () => {
      setRuntimePermissionOverrides(
        new Map([
          [
            permissionOverrideKey(UserRole.SUPER_ADMIN, Permission.CONFIG_FEE),
            PermissionScope.APPROVE,
          ],
        ]),
      );
      denied(AdminDummy, 'plain', 'POST', [UserRole.SUPER_ADMIN]);
      expect(
        allowed(AdminDummy, 'approval', 'POST', [UserRole.SUPER_ADMIN]),
      ).toBe(true);
    });
  });

  describe('/admin/* requires ALL or APPROVE unless explicitly scoped (AC-G2)', () => {
    it.each([UserRole.BUYER, UserRole.SELLER])(
      'denies %s (SELF/SHOP) on an admin controller read',
      (r) => denied(AdminDummy, 'staffRead', 'GET', [r]),
    );

    it('@ScopedAdminRoute lets a SHOP-scoped SELLER through', () => {
      expect(allowed(AdminDummy, 'scopedRead', 'GET', [UserRole.SELLER])).toBe(
        true,
      );
    });

    it('SELF scope (BUYER) is denied on /admin/* even on a @ScopedAdminRoute', () => {
      denied(AdminDummy, 'scopedRead', 'GET', [UserRole.BUYER]);
    });

    it('staff with ALL scope pass without the marker', () => {
      expect(
        allowed(AdminDummy, 'staffRead', 'GET', [UserRole.ACCOUNTANT]),
      ).toBe(true);
    });

    it('non-admin controllers still accept SELF/SHOP scopes', () => {
      expect(allowed(PublicDummy, 'read', 'GET', [UserRole.BUYER])).toBe(true);
      expect(allowed(PublicDummy, 'read', 'GET', [UserRole.SELLER])).toBe(true);
    });

    it('the scoped marker does not grant writes to APPROVE scope', () => {
      denied(AdminDummy, 'plain', 'POST', [UserRole.ACCOUNTANT]);
    });
  });

  describe('basics', () => {
    it('allows handlers without @RequirePermissions', () => {
      expect(allowed(AdminDummy, 'noPermission', 'GET', [UserRole.BUYER])).toBe(
        true,
      );
    });

    it('denies requests without a user', () => {
      denied(AdminDummy, 'plain', 'GET');
    });

    it('denies roles whose scope is NONE', () => {
      denied(AdminDummy, 'plain', 'GET', [UserRole.GUEST]);
    });

    it('uses the best scope across multiple roles', () => {
      expect(
        allowed(AdminDummy, 'plain', 'POST', [
          UserRole.ACCOUNTANT,
          UserRole.SUPER_ADMIN,
        ]),
      ).toBe(true);
    });
  });
});
