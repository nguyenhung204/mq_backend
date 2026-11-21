import { Permission, PermissionScope as P } from '../constants/permissions';
import { UserRole as R } from '../constants/user-role';
import {
  clearRuntimePermissionOverrides,
  getRolePermissionScope,
} from './role-permission.matrix';

/** C2: the full role x permission cells of the refund-case permissions (INV-R3 at the matrix level). */
const N = P.NONE,
  A = P.ALL,
  S = P.SELF,
  H = P.SHOP;
const ROLES = [
  R.GUEST,
  R.BUYER,
  R.SELLER,
  R.WAREHOUSE,
  R.CS,
  R.ACCOUNTANT,
  R.ADMIN,
  R.SUPER_ADMIN,
];
const CELLS: Array<[Permission, P[]]> = [
  [Permission.RESPOND_REFUND_CASE, [N, S, H, N, N, N, N, N]],
  [Permission.VIEW_REFUND_CASES, [N, N, N, N, A, A, A, A]],
  [Permission.OVERRIDE_REFUND_CASE, [N, N, N, N, N, N, A, A]],
  [Permission.EXPORT_ACCOUNTING, [N, N, N, N, N, A, A, A]],
  // C4 sub-accounts: the owner (BUYER / SELLER, own account) and staff create-on-behalf (ADMIN / SUPER_ADMIN, ALL: no approval route exists)
  [Permission.CREATE_SUB_ACCOUNT, [N, S, S, N, N, N, N, N]],
  [Permission.VIEW_SUB_ACCOUNTS, [N, S, S, N, N, N, N, N]],
  [Permission.CREATE_SUB_ACCOUNT_FOR, [N, N, N, N, N, N, A, A]],
];

describe('refund case permissions', () => {
  beforeEach(() => clearRuntimePermissionOverrides());
  it.each(CELLS)('%s', (perm, scopes) => {
    ROLES.forEach((role, i) =>
      expect({ role, scope: getRolePermissionScope(role, perm) }).toEqual({
        role,
        scope: scopes[i],
      }),
    );
  });
  it('nobody holds APPROVE scope on them (no maker-checker detour around the override)', () => {
    for (const [perm] of CELLS)
      for (const role of ROLES)
        expect(getRolePermissionScope(role, perm)).not.toBe(P.APPROVE);
  });
});
