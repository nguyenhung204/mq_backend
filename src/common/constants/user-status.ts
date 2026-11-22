export enum UserStatus {
  ACTIVE = 'ACTIVE',
  /** Awaiting Super Admin approval for role assignment (cannot authenticate). */
  PENDING = 'PENDING',
  LOCKED = 'LOCKED',
  /**
   * C4: a sub-account an OWNER created for an e-mail whose holder has not proven control yet. It cannot log in, buy,
   * earn, receive points or slots; it still holds one of the owner's sub-account slots. The e-mail holder claims it
   * with the emailed code (and picks a password), declines it, or it expires after 7 days (slot given back).
   */
  PENDING_ACTIVATION = 'PENDING_ACTIVATION',
  DELETED = 'DELETED',
}
