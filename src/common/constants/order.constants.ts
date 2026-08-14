/** Default order / settlement currency (matches variant sellingPrice seed). */
export const ORDER_CURRENCY_TWD = 'TWD';

/** RMA evidence upload limits (product-style multipart). */
export const RMA_EVIDENCE_MAX_BYTES = 5 * 1024 * 1024;
export const RMA_EVIDENCE_MAX_COUNT = 5;
export const RMA_EVIDENCE_FIELD = 'images';
export const RMA_EVIDENCE_MAX_WIDTH = 1600;
/** Seller refund transfer proof (single image). */
export const RMA_REFUND_PROOF_FIELD = 'proof';
export const RMA_REFUND_PROOF_MAX_BYTES = 5 * 1024 * 1024;

/** Buyer may open RMA within this many days after DELIVERED. */
export const RMA_WINDOW_DAYS = 7;

/** SLA clocks (hours) — escalate / remind when actor stalls. */
export const RMA_SLA_SELLER_REVIEW_HOURS = 48;
export const RMA_SLA_BUYER_SHIP_HOURS = 7 * 24;
export const RMA_SLA_SELLER_RECEIVE_HOURS = 48;
export const RMA_SLA_SELLER_INSPECT_HOURS = 48;
export const RMA_SLA_BUYER_DISPUTE_HOURS = 7 * 24;
export const RMA_SLA_ADMIN_DISPUTE_HOURS = 48;
export const RMA_SLA_SELLER_REFUND_HOURS = 72;
export const RMA_SLA_BUYER_CONFIRM_HOURS = 7 * 24;
/** Seller must ship rejected goods back to buyer */
export const RMA_SLA_SELLER_GOODS_RETURN_HOURS = 7 * 24;
/** Buyer confirm receipt of goods returned by seller */
export const RMA_SLA_BUYER_GOODS_CONFIRM_HOURS = 7 * 24;

/**
 * Legacy unpaid PENDING expiry (COD without bill / older jobs).
 * Prefer ORDER_UNPAID_NO_BILL_EXPIRE_DAYS for OFF_PLATFORM anti-scam cancel.
 */
export const ORDER_PENDING_EXPIRE_DAYS = 30;

/** Auto-cancel PENDING with no payment proof after this many days. */
export const ORDER_UNPAID_NO_BILL_EXPIRE_DAYS = 3;

/** Escalate PENDING with proof awaiting seller review longer than this. */
export const ORDER_BILL_SELLER_REVIEW_HOURS = 48;

/** Seller rejects on the same PENDING order before auto-escalate to Admin/CS. */
export const ORDER_PAYMENT_MAX_SELLER_REJECTS = 2;

/** Escalate paid orders that have not moved into fulfillment after this. */
export const ORDER_PAID_NO_SHIP_HOURS = 72;

/** Off-platform payment proof upload (single image). */
export const PAYMENT_PROOF_MAX_BYTES = 5 * 1024 * 1024;
export const PAYMENT_PROOF_FIELD = 'proof';
export const PAYMENT_PROOF_MAX_WIDTH = 1600;
