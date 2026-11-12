import { Permission, PermissionScope } from '../constants/permissions';
import { UserRole } from '../constants/user-role';
import {
  clearRuntimePermissionOverrides,
  getDefaultRolePermissionScope,
  getRolePermissionScope,
  hasPermission,
  isMutatingPermissionScope,
  permissionOverrideKey,
  resolvePermissionScope,
  sessionPermissionGrants,
  setRuntimePermissionOverrides,
} from './role-permission.matrix';

describe('ROLE_PERMISSION_MATRIX', () => {
  afterEach(() => {
    clearRuntimePermissionOverrides();
  });

  it('allows guest to register buyer and view public catalog', () => {
    expect(getRolePermissionScope(UserRole.GUEST, Permission.REGISTER_BUYER)).toBe(
      PermissionScope.ALL,
    );
    expect(getRolePermissionScope(UserRole.GUEST, Permission.VIEW_PROD_PUB)).toBe(
      PermissionScope.ALL,
    );
    expect(getRolePermissionScope(UserRole.GUEST, Permission.VIEW_PROFILE)).toBe(
      PermissionScope.NONE,
    );
  });

  it('scopes buyer profile and wallet to SELF', () => {
    expect(getRolePermissionScope(UserRole.BUYER, Permission.VIEW_PROFILE)).toBe(
      PermissionScope.SELF,
    );
    expect(getRolePermissionScope(UserRole.BUYER, Permission.SET_WALLET_PIN)).toBe(
      PermissionScope.SELF,
    );
    expect(getRolePermissionScope(UserRole.BUYER, Permission.CREATE_PRODUCT)).toBe(
      PermissionScope.NONE,
    );
  });

  it('scopes seller product/inventory to SHOP', () => {
    expect(getRolePermissionScope(UserRole.SELLER, Permission.CREATE_PRODUCT)).toBe(
      PermissionScope.SHOP,
    );
    expect(getRolePermissionScope(UserRole.SELLER, Permission.VIEW_INVENTORY)).toBe(
      PermissionScope.SHOP,
    );
  });

  it('gives admin APPROVE-only on seller approval, not create seller upgrade', () => {
    expect(getRolePermissionScope(UserRole.ADMIN, Permission.APPROVE_SELLER)).toBe(
      PermissionScope.APPROVE,
    );
    expect(getRolePermissionScope(UserRole.ADMIN, Permission.UPGRADE_SELLER)).toBe(
      PermissionScope.NONE,
    );
  });

  it('gives super admin ALL on security config', () => {
    expect(
      getRolePermissionScope(UserRole.SUPER_ADMIN, Permission.CONFIG_SECURE),
    ).toBe(PermissionScope.ALL);
    expect(getRolePermissionScope(UserRole.ADMIN, Permission.CONFIG_SECURE)).toBe(
      PermissionScope.NONE,
    );
  });

  it('resolves highest scope across multiple roles', () => {
    expect(
      resolvePermissionScope(
        [UserRole.BUYER, UserRole.ADMIN],
        Permission.DELETE_ACCOUNT,
      ),
    ).toBe(PermissionScope.ALL);
    expect(hasPermission([UserRole.BUYER], Permission.DELETE_ACCOUNT)).toBe(false);
  });

  it('covers accountant finance dual-control cells', () => {
    expect(getRolePermissionScope(UserRole.ACCOUNTANT, Permission.CONFIG_FEE)).toBe(
      PermissionScope.APPROVE,
    );
    expect(
      getRolePermissionScope(UserRole.ACCOUNTANT, Permission.PROCESS_PAYOUT),
    ).toBe(PermissionScope.NONE);
    expect(getRolePermissionScope(UserRole.ACCOUNTANT, Permission.APPROVE_MLM)).toBe(
      PermissionScope.APPROVE,
    );
    expect(getRolePermissionScope(UserRole.ADMIN, Permission.APPROVE_MLM)).toBe(
      PermissionScope.NONE,
    );
    expect(
      getRolePermissionScope(UserRole.ACCOUNTANT, Permission.PAYOUT_SELLER),
    ).toBe(PermissionScope.APPROVE);
    expect(getRolePermissionScope(UserRole.ADMIN, Permission.PROCESS_PAYOUT)).toBe(
      PermissionScope.NONE,
    );
  });

  it('scopes off-platform payment confirmation roles', () => {
    expect(
      getRolePermissionScope(UserRole.SELLER, Permission.CONFIRM_ORDER_PAYMENT),
    ).toBe(PermissionScope.SHOP);
    expect(
      getRolePermissionScope(
        UserRole.WAREHOUSE,
        Permission.CONFIRM_ORDER_PAYMENT,
      ),
    ).toBe(PermissionScope.NONE);
    expect(
      getRolePermissionScope(UserRole.CS, Permission.CONFIRM_ORDER_PAYMENT),
    ).toBe(PermissionScope.NONE);
    expect(
      getRolePermissionScope(UserRole.ADMIN, Permission.FORCE_ORDER_PAYMENT),
    ).toBe(PermissionScope.ALL);
    expect(
      getRolePermissionScope(UserRole.WAREHOUSE, Permission.FORCE_ORDER_PAYMENT),
    ).toBe(PermissionScope.NONE);
  });

  it('applies runtime overrides over defaults and clears back', () => {
    expect(
      getDefaultRolePermissionScope(UserRole.BUYER, Permission.CREATE_PRODUCT),
    ).toBe(PermissionScope.NONE);

    setRuntimePermissionOverrides(
      new Map([
        [
          permissionOverrideKey(UserRole.BUYER, Permission.CREATE_PRODUCT),
          PermissionScope.SELF,
        ],
      ]),
    );

    expect(
      getRolePermissionScope(UserRole.BUYER, Permission.CREATE_PRODUCT),
    ).toBe(PermissionScope.SELF);
    expect(
      resolvePermissionScope([UserRole.BUYER], Permission.CREATE_PRODUCT),
    ).toBe(PermissionScope.SELF);

    clearRuntimePermissionOverrides();
    expect(
      getRolePermissionScope(UserRole.BUYER, Permission.CREATE_PRODUCT),
    ).toBe(PermissionScope.NONE);
  });

  it('resolves highest scope including overrides across roles', () => {
    setRuntimePermissionOverrides(
      new Map([
        [
          permissionOverrideKey(UserRole.BUYER, Permission.VIEW_ORDER),
          PermissionScope.ALL,
        ],
      ]),
    );
    expect(
      resolvePermissionScope(
        [UserRole.BUYER, UserRole.SELLER],
        Permission.VIEW_ORDER,
      ),
    ).toBe(PermissionScope.ALL);
  });

  it('exposes accountant session grants as view/export, not fund mutations', () => {
    const grants = sessionPermissionGrants([UserRole.ACCOUNTANT]);
    expect(grants.permissionScopes[Permission.VIEW_MLM_COMSN]).toBe(
      PermissionScope.ALL,
    );
    expect(grants.permissionScopes[Permission.EXPORT_REPORT]).toBe(
      PermissionScope.ALL,
    );
    expect(grants.permissionScopes[Permission.PAYOUT_SELLER]).toBe(
      PermissionScope.APPROVE,
    );
    expect(grants.permissionScopes[Permission.APPROVE_MLM]).toBe(
      PermissionScope.APPROVE,
    );
    expect(grants.permissionScopes[Permission.PROCESS_PAYOUT]).toBeUndefined();
    expect(grants.permissions).toContain(Permission.APPROVE_MLM);
    expect(isMutatingPermissionScope(PermissionScope.APPROVE)).toBe(false);
    expect(isMutatingPermissionScope(PermissionScope.ALL)).toBe(true);
  });

  it('includes Super Admin ACCOUNTANT overrides in session grants', () => {
    setRuntimePermissionOverrides(
      new Map([
        [
          permissionOverrideKey(UserRole.ACCOUNTANT, Permission.APPROVE_MLM),
          PermissionScope.ALL,
        ],
      ]),
    );
    const grants = sessionPermissionGrants([UserRole.ACCOUNTANT]);
    expect(grants.permissionScopes[Permission.APPROVE_MLM]).toBe(
      PermissionScope.ALL,
    );
    expect(grants.permissions).toContain(Permission.APPROVE_MLM);
  });

  it('R2: multi-role resolution picks the highest scope (APPROVE < SELF < SHOP < ALL)', () => {
    // VIEW_ORDER: BUYER=SELF, SELLER=SHOP, WAREHOUSE=ALL
    expect(
      resolvePermissionScope([UserRole.BUYER, UserRole.SELLER], Permission.VIEW_ORDER),
    ).toBe(PermissionScope.SHOP);
    expect(
      resolvePermissionScope([UserRole.SELLER, UserRole.BUYER], Permission.VIEW_ORDER),
    ).toBe(PermissionScope.SHOP);
    expect(
      resolvePermissionScope(
        [UserRole.BUYER, UserRole.SELLER, UserRole.WAREHOUSE],
        Permission.VIEW_ORDER,
      ),
    ).toBe(PermissionScope.ALL);
    // CANCEL_ORDER: BUYER=SELF, CS=APPROVE -> SELF outranks APPROVE
    expect(
      resolvePermissionScope([UserRole.CS, UserRole.BUYER], Permission.CANCEL_ORDER),
    ).toBe(PermissionScope.SELF);
    expect(resolvePermissionScope([UserRole.CS], Permission.CANCEL_ORDER)).toBe(
      PermissionScope.APPROVE,
    );
    expect(resolvePermissionScope([], Permission.VIEW_ORDER)).toBe(PermissionScope.NONE);
  });
});
