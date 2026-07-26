export enum UserStatus {
  ACTIVE = 'ACTIVE',
  /** Awaiting Super Admin approval for role assignment (cannot authenticate). */
  PENDING = 'PENDING',
  LOCKED = 'LOCKED',
  DELETED = 'DELETED',
}
