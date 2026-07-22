export enum UserRole {
  GUEST = 'GUEST',
  BUYER = 'BUYER',
  SELLER = 'SELLER',
  WAREHOUSE = 'WAREHOUSE',
  CS = 'CS',
  ACCOUNTANT = 'ACCOUNTANT',
  ADMIN = 'ADMIN',
  SUPER_ADMIN = 'SUPER_ADMIN',
}

/** Roles that can be persisted on a user account (not GUEST). */
export const ASSIGNABLE_ROLES: UserRole[] = [
  UserRole.BUYER,
  UserRole.SELLER,
  UserRole.WAREHOUSE,
  UserRole.CS,
  UserRole.ACCOUNTANT,
  UserRole.ADMIN,
  UserRole.SUPER_ADMIN,
];

/** Shop-scoped operational staff roles (require users.shopId). */
export const SHOP_STAFF_ROLES: UserRole[] = [
  UserRole.WAREHOUSE,
  UserRole.CS,
  UserRole.ACCOUNTANT,
];

export function isShopStaffRole(role: UserRole): boolean {
  return SHOP_STAFF_ROLES.includes(role);
}

export function staffRoleLabel(role: UserRole): string {
  switch (role) {
    case UserRole.WAREHOUSE:
      return 'Nhân viên kho';
    case UserRole.CS:
      return 'Nhân viên CSKH';
    case UserRole.ACCOUNTANT:
      return 'Kế toán';
    default:
      return role;
  }
}