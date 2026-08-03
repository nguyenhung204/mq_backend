/**
 * Exhaustive RBAC integrity: no role may exercise a permission outside its matrix cell.
 * Complements the sample-based verify.spec with full Permission × Role coverage.
 */
import { Permission, PermissionScope } from '../constants/permissions';
import { UserRole } from '../constants/user-role';
import { RbacService } from './rbac.service';
import {
  clearRuntimePermissionOverrides,
  getDefaultRolePermissionScope,
  getRolePermissionScope,
  hasPermission,
  permissionOverrideKey,
  resolvePermissionScope,
  ROLE_PERMISSION_MATRIX,
  setRuntimePermissionOverrides,
} from './role-permission.matrix';

const ALL_ROLES = Object.values(UserRole);
const ALL_PERMISSIONS = Object.values(Permission);

describe('RBAC integrity — no role exceeds its matrix permissions', () => {
  const rbac = new RbacService();

  beforeEach(() => {
    clearRuntimePermissionOverrides();
  });

  afterEach(() => {
    clearRuntimePermissionOverrides();
  });

  it('matrix defines every Permission × UserRole cell', () => {
    for (const permission of ALL_PERMISSIONS) {
      expect(ROLE_PERMISSION_MATRIX[permission]).toBeDefined();
      for (const role of ALL_ROLES) {
        expect(ROLE_PERMISSION_MATRIX[permission][role]).toBeDefined();
        expect(Object.values(PermissionScope)).toContain(
          ROLE_PERMISSION_MATRIX[permission][role],
        );
      }
    }
  });

  it.each(ALL_ROLES)(
    '%s: hasPermission / RbacService.can match matrix (NONE = deny)',
    (role) => {
      for (const permission of ALL_PERMISSIONS) {
        const scope = getDefaultRolePermissionScope(role, permission);
        const allowed = scope !== PermissionScope.NONE;

        expect(getRolePermissionScope(role, permission)).toBe(scope);
        expect(hasPermission([role], permission)).toBe(allowed);
        expect(rbac.can([role], permission)).toBe(allowed);
        expect(rbac.getRoleScope(role, permission)).toBe(scope);
        expect(rbac.getScope([role], permission)).toBe(scope);
      }
    },
  );

  it.each(ALL_ROLES)(
    '%s: cannot gain another role permission just by existing as itself',
    (role) => {
      for (const permission of ALL_PERMISSIONS) {
        if (getDefaultRolePermissionScope(role, permission) !== PermissionScope.NONE) {
          continue;
        }
        // Explicit deny set — role must not sneak access via resolve/can
        expect(resolvePermissionScope([role], permission)).toBe(
          PermissionScope.NONE,
        );
        expect(rbac.can([role], permission)).toBe(false);
      }
    },
  );

  it('multi-role resolve never exceeds the best scope among those roles', () => {
    const samples: UserRole[][] = [
      [UserRole.BUYER, UserRole.SELLER],
      [UserRole.BUYER, UserRole.ADMIN],
      [UserRole.ACCOUNTANT, UserRole.ADMIN],
      [UserRole.WAREHOUSE, UserRole.CS],
      [UserRole.GUEST, UserRole.SUPER_ADMIN],
    ];

    for (const roles of samples) {
      for (const permission of ALL_PERMISSIONS) {
        const individual = roles.map((r) => getRolePermissionScope(r, permission));
        const resolved = resolvePermissionScope(roles, permission);
        expect(individual).toContain(resolved);

        // Must not invent access if every role is NONE
        if (individual.every((s) => s === PermissionScope.NONE)) {
          expect(resolved).toBe(PermissionScope.NONE);
          expect(rbac.can(roles, permission)).toBe(false);
        }
      }
    }
  });

  it('override on one role does not grant or change another role', () => {
    setRuntimePermissionOverrides(
      new Map([
        [
          permissionOverrideKey(UserRole.BUYER, Permission.CONFIG_SYS),
          PermissionScope.ALL,
        ],
      ]),
    );

    expect(getRolePermissionScope(UserRole.BUYER, Permission.CONFIG_SYS)).toBe(
      PermissionScope.ALL,
    );
    expect(getRolePermissionScope(UserRole.ADMIN, Permission.CONFIG_SYS)).toBe(
      getDefaultRolePermissionScope(UserRole.ADMIN, Permission.CONFIG_SYS),
    );
    expect(getRolePermissionScope(UserRole.SELLER, Permission.CONFIG_SYS)).toBe(
      PermissionScope.NONE,
    );
    expect(rbac.can([UserRole.SELLER], Permission.CONFIG_SYS)).toBe(false);
    expect(rbac.can([UserRole.ADMIN], Permission.CONFIG_SYS)).toBe(true);
  });

  it('ADMIN cannot use SUPER_ADMIN-only CONFIG_SECURE', () => {
    expect(
      getDefaultRolePermissionScope(UserRole.ADMIN, Permission.CONFIG_SECURE),
    ).toBe(PermissionScope.NONE);
    expect(rbac.can([UserRole.ADMIN], Permission.CONFIG_SECURE)).toBe(false);
    expect(rbac.can([UserRole.SUPER_ADMIN], Permission.CONFIG_SECURE)).toBe(true);
  });

  it('only SUPER_ADMIN and ADMIN have CONFIG_SYS by default; only SA has ALL', () => {
    for (const role of ALL_ROLES) {
      const scope = getDefaultRolePermissionScope(role, Permission.CONFIG_SYS);
      if (role === UserRole.SUPER_ADMIN) {
        expect(scope).toBe(PermissionScope.ALL);
        expect(rbac.can([role], Permission.CONFIG_SYS)).toBe(true);
      } else if (role === UserRole.ADMIN) {
        expect(scope).toBe(PermissionScope.APPROVE);
        expect(rbac.can([role], Permission.CONFIG_SYS)).toBe(true);
        expect(rbac.isApproveOnly([role], Permission.CONFIG_SYS)).toBe(true);
      } else {
        expect(scope).toBe(PermissionScope.NONE);
        expect(rbac.can([role], Permission.CONFIG_SYS)).toBe(false);
      }
    }
  });

  it('GUEST / BUYER / SELLER / staff roles cannot MANAGE_STAFF or ASSIGN_ROLES', () => {
    const forbiddenRoles = [
      UserRole.GUEST,
      UserRole.BUYER,
      UserRole.SELLER,
      UserRole.WAREHOUSE,
      UserRole.CS,
      UserRole.ACCOUNTANT,
    ];
    for (const role of forbiddenRoles) {
      expect(rbac.can([role], Permission.MANAGE_STAFF)).toBe(false);
      expect(rbac.can([role], Permission.ASSIGN_ROLES)).toBe(false);
    }
    expect(rbac.can([UserRole.ADMIN], Permission.MANAGE_STAFF)).toBe(true);
    expect(rbac.can([UserRole.ADMIN], Permission.ASSIGN_ROLES)).toBe(true);
    expect(rbac.isApproveOnly([UserRole.ADMIN], Permission.ASSIGN_ROLES)).toBe(
      true,
    );
  });
});
