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

/**
 * Auto-cancel PENDING with no payment proof after this many elapsed days.
 * Clock is createdAt + HOURS (not calendar days, not job wall-clock).
 */
export const ORDER_UNPAID_NO_BILL_EXPIRE_DAYS = 3;
export const ORDER_UNPAID_NO_BILL_EXPIRE_HOURS =
  ORDER_UNPAID_NO_BILL_EXPIRE_DAYS * 24;

/** Escalate PENDING with proof awaiting seller review longer than this. */
export const ORDER_BILL_SELLER_REVIEW_HOURS = 48;

/** Seller rejects on the same PENDING order before auto-escalate to Admin/CS. */
export const ORDER_PAYMENT_MAX_SELLER_REJECTS = 2;

/** Escalate paid orders that have not moved into fulfillment after this. */
export const ORDER_PAID_NO_SHIP_HOURS = 72;

/**
 * R7 + C1-5 (client D7/E2): payment proofs (bills) are kept for 2 years from the
 * order's completion (DELIVERED, `delivered_at`) or, for a CANCELLED / REFUNDED /
 * REFUND_APPROVED order, from the cancel/refund date (latest order status history
 * row of that status), Asia/Taipei calendar date, and may be deleted only from the
 * day AFTER that anniversary. ONE notice goes out 30 days before the deletion day.
 * In-flight orders are never purged.
 * RMA evidence / refund proofs are also kept 2 years, counted from their upload (MQ-16, constants below).
 */
export const PAYMENT_PROOF_RETENTION_YEARS = 2;
export const PAYMENT_PROOF_NOTICE_DAYS_BEFORE = [30] as const;

/** MQ-16 (RMA evidence and refund proofs): days from upload until deletion: 2 years, a leap day included. */
export const PROOF_RETENTION_DAYS = 731;
/** First in-app reminder, in days after upload (30 days remaining). */
export const PROOF_NOTICE_DAY = PROOF_RETENTION_DAYS - 30;
/** Second reminder, in days after upload (15 days remaining). */
export const PROOF_REMIND_DAY = PROOF_RETENTION_DAYS - 15;

/** Off-platform payment proof upload (single image). */
export const PAYMENT_PROOF_MAX_BYTES = 5 * 1024 * 1024;
export const PAYMENT_PROOF_FIELD = 'proof';
export const PAYMENT_PROOF_MAX_WIDTH = 1600;
