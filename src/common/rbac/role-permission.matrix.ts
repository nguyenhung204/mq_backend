import { Permission, PermissionScope } from '../constants/permissions';
import { UserRole } from '../constants/user-role';

type RoleScopeMap = Record<UserRole, PermissionScope>;

const N = PermissionScope.NONE;
const A = PermissionScope.ALL;
const S = PermissionScope.SELF;
const H = PermissionScope.SHOP;
const P = PermissionScope.APPROVE;

/** key = `${role}:${permission}` — only cells that differ from defaults. */
let runtimeOverrides = new Map<string, PermissionScope>();

export function permissionOverrideKey(
  role: UserRole,
  permission: Permission,
): string {
  return `${role}:${permission}`;
}

/**
 * Replace in-memory runtime overrides (loaded from DB on boot / after admin write).
 * Call sites using getRolePermissionScope / resolvePermissionScope pick these up.
 */
export function setRuntimePermissionOverrides(
  overrides: ReadonlyMap<string, PermissionScope>,
): void {
  runtimeOverrides = new Map(overrides);
}

export function getRuntimePermissionOverrides(): ReadonlyMap<
  string,
  PermissionScope
> {
  return runtimeOverrides;
}

export function clearRuntimePermissionOverrides(): void {
  runtimeOverrides = new Map();
}

function row(
  guest: PermissionScope,
  buyer: PermissionScope,
  seller: PermissionScope,
  warehouse: PermissionScope,
  cs: PermissionScope,
  accountant: PermissionScope,
  admin: PermissionScope,
  superAdmin: PermissionScope,
): RoleScopeMap {
  return {
    [UserRole.GUEST]: guest,
    [UserRole.BUYER]: buyer,
    [UserRole.SELLER]: seller,
    [UserRole.WAREHOUSE]: warehouse,
    [UserRole.CS]: cs,
    [UserRole.ACCOUNTANT]: accountant,
    [UserRole.ADMIN]: admin,
    [UserRole.SUPER_ADMIN]: superAdmin,
  };
}

/**
 * Default role → permission scope matrix (product source of truth).
 * Columns: GUEST | BUYER | SELLER | WAREHOUSE | CS | ACCOUNTANT | ADMIN | SUPER_ADMIN
 */
export const ROLE_PERMISSION_MATRIX: Record<Permission, RoleScopeMap> = {
  [Permission.VIEW_PROFILE]: row(N, S, S, S, S, S, A, A),
  [Permission.EDIT_PROFILE]: row(N, S, S, S, S, S, A, A),
  [Permission.REGISTER_BUYER]: row(A, N, N, N, N, N, A, A),
  [Permission.DELETE_ACCOUNT]: row(N, N, N, N, N, N, A, A),
  [Permission.SET_WALLET_PIN]: row(N, S, S, N, N, N, N, A),
  [Permission.UPGRADE_SELLER]: row(N, S, N, N, N, N, N, A),
  [Permission.APPROVE_SELLER]: row(N, N, N, N, N, N, P, A),
  [Permission.VIEW_SHOP]: row(A, A, A, A, A, A, A, A),
  [Permission.EDIT_SHOP]: row(N, N, H, N, N, N, A, A),
  [Permission.SUSPEND_SHOP]: row(N, N, N, N, N, N, P, A),
  [Permission.VIEW_PROD_PUB]: row(A, A, A, A, A, A, A, A),
  [Permission.VIEW_PROD_BKG]: row(N, N, H, A, A, N, A, A),
  [Permission.CREATE_PRODUCT]: row(N, N, H, N, N, N, A, A),
  [Permission.EDIT_PRODUCT]: row(N, N, H, N, N, N, A, A),
  [Permission.DELETE_PRODUCT]: row(N, N, H, N, N, N, P, A),
  [Permission.APPROVE_PRODUCT]: row(N, N, N, N, N, N, P, A),
  [Permission.MANAGE_BANNED]: row(N, N, N, N, N, N, P, A),
  [Permission.VIEW_INVENTORY]: row(N, N, H, A, N, N, A, A),
  [Permission.ADD_INVENTORY]: row(N, N, H, A, N, N, P, A),
  [Permission.EDIT_INVENTORY]: row(N, N, H, A, N, N, P, A),
  [Permission.SYNC_INVENTORY]: row(N, N, H, A, N, N, A, A),
  [Permission.WARN_INVENTORY]: row(N, N, H, A, N, N, A, A),
  [Permission.VIEW_ORDER]: row(N, S, H, A, A, A, A, A),
  [Permission.CREATE_ORDER]: row(N, S, S, N, N, N, A, A),
  [Permission.UPDATE_ORDER]: row(N, N, H, A, A, N, A, A),
  // Seller SHOP + Admin/SuperAdmin ALL — Warehouse/CS must not confirm TT
  [Permission.CONFIRM_ORDER_PAYMENT]: row(N, N, H, N, N, N, A, A),
  [Permission.FORCE_ORDER_PAYMENT]: row(N, N, N, N, N, N, A, A),
  [Permission.CANCEL_ORDER]: row(N, S, H, N, P, N, A, A),
  [Permission.DELETE_ORDER]: row(N, N, N, N, N, N, P, A),
  [Permission.PROCESS_RMA]: row(N, S, H, A, A, N, A, A),
  [Permission.VIEW_TRANSACT]: row(N, S, H, N, N, A, A, A),
  [Permission.PAYOUT_SELLER]: row(N, N, H, N, N, P, P, A),
  [Permission.CONFIG_FEE]: row(N, N, N, N, N, P, N, A),
  [Permission.CONFIG_PAYMENT]: row(N, N, N, N, N, P, N, A),
  [Permission.EXPORT_REPORT]: row(N, N, H, N, N, A, A, A),
  [Permission.CALC_LAND_COST]: row(N, S, H, N, N, A, A, A), // logic sheet #37: not offered to CS
  [Permission.GET_REF_LINK]: row(N, S, S, N, N, N, N, A),
  [Permission.VIEW_MLM_TREE]: row(N, S, S, N, N, A, A, A),
  [Permission.VIEW_MLM_COMSN]: row(N, S, S, N, N, A, A, A),
  [Permission.CONFIG_MLM]: row(N, N, N, N, N, P, N, A),
  // customer Q4: "suất do admin nhập, admin chuyển" -> ADMIN and SUPER_ADMIN set and transfer slots; rates, settings and the settlement run stay SUPER_ADMIN (CONFIG_MLM / CONFIG_SYS)
  [Permission.MANAGE_DIVIDEND_SLOTS]: row(N, N, N, N, N, N, A, A),
  [Permission.APPROVE_MLM]: row(N, N, N, N, N, P, N, A),
  [Permission.VIEW_LEADERBD]: row(A, A, A, N, N, A, A, A),
  [Permission.VIEW_WALLET]: row(N, S, S, N, N, A, A, A),
  [Permission.TRANSFER_P2P]: row(N, S, S, N, N, N, N, A),
  [Permission.CREATE_PAYOUT]: row(N, S, S, N, N, N, N, A),
  [Permission.APPROVE_PAYOUT]: row(N, N, N, N, N, P, P, A),
  [Permission.PROCESS_PAYOUT]: row(N, N, N, N, N, N, N, A),
  [Permission.ADJUST_POINTS]: row(N, N, N, N, N, N, P, A),
  [Permission.VIEW_MKT_MAT]: row(N, N, A, N, A, N, A, A),
  [Permission.MANAGE_CONTENT]: row(N, N, N, N, N, N, A, A),
  [Permission.MANAGE_PROMO]: row(N, N, H, N, N, N, A, A),
  [Permission.APPROVE_PROMO]: row(N, N, N, N, N, N, P, A),
  [Permission.VIEW_USERS]: row(N, N, N, N, N, A, A, A),
  [Permission.MANAGE_STAFF]: row(N, N, N, N, N, N, A, A),
  [Permission.ASSIGN_ROLES]: row(N, N, N, N, N, N, P, A),
  [Permission.VIEW_AUDIT_LOG]: row(N, N, N, N, N, N, A, A), // logic sheet #37: not offered to ACCOUNTANT
  [Permission.CONFIG_SYS]: row(N, N, N, N, N, N, P, A),
  [Permission.BACKUP_RESTORE]: row(N, N, N, N, N, N, P, A),
  [Permission.CONFIG_SECURE]: row(N, N, N, N, N, N, N, A),
  [Permission.VIEW_CUST_DATA]: row(N, N, H, N, A, A, A, A),
  [Permission.PROCESS_DSAR]: row(N, N, N, N, N, N, P, A),
  [Permission.CREATE_REVIEW]: row(N, S, S, N, N, N, N, A),
  [Permission.VIEW_REVIEW]: row(A, A, A, A, A, A, A, A),
  [Permission.REPLY_REVIEW]: row(N, N, H, N, N, N, A, A),
  [Permission.MODERATE_REVIEW]: row(N, N, N, N, N, N, A, A),
  [Permission.SEND_NOTIFICATION]: row(N, N, N, N, N, N, A, A),
  // C2 refund cases: own routes (BUYER SELF / SELLER SHOP), staff read, override and accounting export
  [Permission.RESPOND_REFUND_CASE]: row(N, S, H, N, N, N, N, N),
  [Permission.VIEW_REFUND_CASES]: row(N, N, N, N, A, A, A, A),
  [Permission.OVERRIDE_REFUND_CASE]: row(N, N, N, N, N, N, A, A),
  [Permission.EXPORT_ACCOUNTING]: row(N, N, N, N, N, A, A, A),
  // C4: owner routes (BUYER / SELLER, own account only), staff create on behalf (ALL, no approval route)
  [Permission.CREATE_SUB_ACCOUNT]: row(N, S, S, N, N, N, N, N),
  [Permission.VIEW_SUB_ACCOUNTS]: row(N, S, S, N, N, N, N, N),
  [Permission.CREATE_SUB_ACCOUNT_FOR]: row(N, N, N, N, N, N, A, A),
};

const SCOPE_RANK: Record<PermissionScope, number> = {
  [PermissionScope.NONE]: 0,
  [PermissionScope.APPROVE]: 1,
  [PermissionScope.SELF]: 2,
  [PermissionScope.SHOP]: 3,
  [PermissionScope.ALL]: 4,
};

export function getDefaultRolePermissionScope(
  role: UserRole,
  permission: Permission,
): PermissionScope {
  return ROLE_PERMISSION_MATRIX[permission]?.[role] ?? PermissionScope.NONE;
}

export function getRolePermissionScope(
  role: UserRole,
  permission: Permission,
): PermissionScope {
  const override = runtimeOverrides.get(
    permissionOverrideKey(role, permission),
  );
  if (override !== undefined) {
    return override;
  }
  return getDefaultRolePermissionScope(role, permission);
}

export function resolvePermissionScope(
  roles: UserRole[],
  permission: Permission,
): PermissionScope {
  let best = PermissionScope.NONE;
  for (const role of roles) {
    const scope = getRolePermissionScope(role, permission);
    if (SCOPE_RANK[scope] > SCOPE_RANK[best]) {
      best = scope;
    }
  }
  return best;
}

export function hasPermission(
  roles: UserRole[],
  permission: Permission,
): boolean {
  return resolvePermissionScope(roles, permission) !== PermissionScope.NONE;
}

export function canApproveOnly(
  roles: UserRole[],
  permission: Permission,
): boolean {
  return resolvePermissionScope(roles, permission) === PermissionScope.APPROVE;
}

const MUTATING_SCOPES = new Set<PermissionScope>([
  PermissionScope.ALL,
  PermissionScope.SELF,
  PermissionScope.SHOP,
]);

/** Non-NONE grants for the session user (includes runtime RBAC overrides). */
export function sessionPermissionGrants(roles: UserRole[]): {
  permissions: Permission[];
  permissionScopes: Partial<Record<Permission, PermissionScope>>;
} {
  const permissions: Permission[] = [];
  const permissionScopes: Partial<Record<Permission, PermissionScope>> = {};
  for (const permission of Object.values(Permission)) {
    const scope = resolvePermissionScope(roles, permission);
    if (scope === PermissionScope.NONE) continue;
    permissions.push(permission);
    permissionScopes[permission] = scope;
  }
  return { permissions, permissionScopes };
}

export function isMutatingPermissionScope(scope: PermissionScope): boolean {
  return MUTATING_SCOPES.has(scope);
}
