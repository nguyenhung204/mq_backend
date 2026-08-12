/** Default order / settlement currency (matches variant sellingPrice seed). */
export const ORDER_CURRENCY_TWD = 'TWD';

/** RMA evidence upload limits (product-style multipart). */
export const RMA_EVIDENCE_MAX_BYTES = 5 * 1024 * 1024;
export const RMA_EVIDENCE_MAX_COUNT = 5;
export const RMA_EVIDENCE_FIELD = 'images';
export const RMA_EVIDENCE_MAX_WIDTH = 1600;

/** Buyer may open RMA within this many days after DELIVERED. */
export const RMA_WINDOW_DAYS = 7;

/**
 * Legacy unpaid PENDING expiry (COD without bill / older jobs).
 * Prefer ORDER_UNPAID_NO_BILL_EXPIRE_DAYS for OFF_PLATFORM anti-scam cancel.
 */
export const ORDER_PENDING_EXPIRE_DAYS = 30;

/** Auto-cancel PENDING with no payment proof after this many days. */
export const ORDER_UNPAID_NO_BILL_EXPIRE_DAYS = 3;

/** Escalate PENDING with proof awaiting seller review longer than this. */
export const ORDER_BILL_SELLER_REVIEW_HOURS = 48;

/** Escalate paid orders that have not moved into fulfillment after this. */
export const ORDER_PAID_NO_SHIP_HOURS = 72;

/** Off-platform payment proof upload (single image). */
export const PAYMENT_PROOF_MAX_BYTES = 5 * 1024 * 1024;
export const PAYMENT_PROOF_FIELD = 'proof';
export const PAYMENT_PROOF_MAX_WIDTH = 1600;
