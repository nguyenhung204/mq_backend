/**
 * Checkout payment methods.
 * Prefer OFF_PLATFORM for bank-transfer / off-platform settlement.
 * COD kept for backward compatibility (same PENDING flow as OFF_PLATFORM).
 */
export enum PaymentMethod {
  /** Legacy alias — same initial PENDING behavior as OFF_PLATFORM. */
  COD = 'COD',
  /** Off-platform bank transfer — buyer uploads proof; seller confirms. */
  OFF_PLATFORM = 'OFF_PLATFORM',
  /** Dev/test stub — order starts PAID. */
  MOCK = 'MOCK',
}
