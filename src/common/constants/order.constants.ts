/** Default order / settlement currency (matches variant sellingPrice seed). */
export const ORDER_CURRENCY_USD = 'USD';

/** RMA evidence upload limits (product-style multipart). */
export const RMA_EVIDENCE_MAX_BYTES = 5 * 1024 * 1024;
export const RMA_EVIDENCE_MAX_COUNT = 5;
export const RMA_EVIDENCE_FIELD = 'images';
export const RMA_EVIDENCE_MAX_WIDTH = 1600;

/** Buyer may open RMA within this many days after DELIVERED. */
export const RMA_WINDOW_DAYS = 7;

/** Auto-cancel unpaid PENDING orders older than this. */
export const ORDER_PENDING_EXPIRE_DAYS = 30;
