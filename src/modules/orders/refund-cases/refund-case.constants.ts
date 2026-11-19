export enum RefundCaseStatus {
  /** Waiting for the seller to transfer the refund outside the system. */
  OPEN = 'OPEN',
  /** The seller says it transferred; waiting for the buyer. */
  SELLER_MARKED_PAID = 'SELLER_MARKED_PAID',
  /** The buyer confirmed receipt. Transient: the case closes in the same transaction. */
  BUYER_CONFIRMED = 'BUYER_CONFIRMED',
  /** The buyer says the money did not arrive. */
  BUYER_DISPUTED = 'BUYER_DISPUTED',
  /** Terminal. */
  CLOSED = 'CLOSED',
}

export enum RefundCaseSource {
  /** A paid order was cancelled by staff (order_refund_obligations). */
  CANCEL = 'CANCEL',
  /** An approved RMA reached REFUND_PENDING. */
  RMA = 'RMA',
}

export enum RefundCaseEventKind {
  CREATED = 'CREATED',
  SELLER_MARK_PAID = 'SELLER_MARK_PAID',
  BUYER_CONFIRM = 'BUYER_CONFIRM',
  BUYER_DISPUTE = 'BUYER_DISPUTE',
  AUTO_CLOSE = 'AUTO_CLOSE',
  ADMIN_OVERRIDE = 'ADMIN_OVERRIDE',
  /** The RMA workflow (money truth for RMA cases) moved the case and the actor is neither the buyer nor an admin. */
  RMA_SYNC = 'RMA_SYNC',
}

export type RefundCaseActorRole =
  'BUYER' | 'SELLER' | 'ADMIN' | 'SUPER_ADMIN' | 'STAFF' | 'SYSTEM';
export type RefundCaseOnBehalfOf = 'BUYER' | 'SELLER';

export const ALL_REFUND_CASE_STATUSES = Object.values(RefundCaseStatus);
export const REFUND_REASON_MIN = 3;
export const REFUND_NOTE_MAX = 1000;
export const REFUND_REFERENCE_MAX = 120;
