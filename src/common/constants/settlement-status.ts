export enum SettlementStatus {
  PENDING_RECONCILE = 'PENDING_RECONCILE',
  /** Attached to a PENDING seller payout slip. */
  INCLUDED_IN_PAYOUT = 'INCLUDED_IN_PAYOUT',
  /** Seller payout COMPLETED (stub or real transfer). */
  PAID_OUT = 'PAID_OUT',
  /** Order refunded after sales eligibility — excluded from reconcile totals. */
  VOIDED = 'VOIDED',
}
