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
