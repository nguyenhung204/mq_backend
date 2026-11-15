/**
 * R5: since when has the seller had this bill to handle? Normally the first proof.
 * After ANY rejection (seller or admin/CS) the buyer's re-upload starts a new wait:
 * `payment_reuploaded_at` (stamped by the upload when the bill had been rejected), not the
 * first proof, so a late re-upload is never auto-cancelled at once.
 */
export interface StaleBillClockFields {
  paymentReuploadedAt?: Date | null;
  paymentFirstProofAt?: Date | null;
  paymentProofUploadedAt?: Date | null;
  paymentRejectCount?: number | null;
}

export function staleBillSince(o: StaleBillClockFields): Date | null {
  if (o.paymentReuploadedAt) return o.paymentReuploadedAt;
  // rows from before payment_reuploaded_at existed: a seller rejection is counted
  if ((o.paymentRejectCount ?? 0) > 0 && o.paymentProofUploadedAt) {
    return o.paymentProofUploadedAt;
  }
  return o.paymentFirstProofAt ?? null;
}

/** Same rule as SQL over the `o` alias of orders. */
export const STALE_BILL_SINCE_SQL =
  'COALESCE(o.payment_reuploaded_at, CASE WHEN o.payment_reject_count > 0 THEN o.payment_proof_uploaded_at END, o.payment_first_proof_at)';
