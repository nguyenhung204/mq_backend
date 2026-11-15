/**
 * R5: since when has the seller had this bill to handle? Normally the first proof.
 * After a seller rejection (payment_reject_count > 0) the buyer's re-upload starts
 * a new wait: the latest upload, not the first one, so a late re-upload is never
 * auto-cancelled at once.
 */
export interface StaleBillClockFields {
  paymentFirstProofAt?: Date | null;
  paymentProofUploadedAt?: Date | null;
  paymentRejectCount?: number | null;
}

export function staleBillSince(o: StaleBillClockFields): Date | null {
  if ((o.paymentRejectCount ?? 0) > 0 && o.paymentProofUploadedAt) {
    return o.paymentProofUploadedAt;
  }
  return o.paymentFirstProofAt ?? null;
}

/** Same rule as SQL over the `o` alias of orders. */
export const STALE_BILL_SINCE_SQL =
  'COALESCE(CASE WHEN o.payment_reject_count > 0 THEN o.payment_proof_uploaded_at END, o.payment_first_proof_at)';
