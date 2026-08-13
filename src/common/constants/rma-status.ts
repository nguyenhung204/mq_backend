export enum RmaStatus {
  /** @deprecated Legacy — treat as REQUESTED */
  PENDING = 'PENDING',
  REQUESTED = 'REQUESTED',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  RETURN_SHIPPED = 'RETURN_SHIPPED',
  RETURN_RECEIVED = 'RETURN_RECEIVED',
  /** Seller rejected goods after inspection */
  RETURN_REJECTED = 'RETURN_REJECTED',
  /** Buyer opened dispute after RETURN_REJECTED */
  DISPUTED = 'DISPUTED',
  REFUND_PENDING = 'REFUND_PENDING',
  REFUND_SENT = 'REFUND_SENT',
  /**
   * No refund — seller must ship goods back to buyer
   * (admin upheld reject, or dispute window expired).
   */
  GOODS_RETURN_PENDING = 'GOODS_RETURN_PENDING',
  /** Seller shipped goods back; awaiting buyer confirm */
  GOODS_RETURN_SHIPPED = 'GOODS_RETURN_SHIPPED',
  /** Successful refund path closed by buyer confirm or admin force */
  COMPLETED = 'COMPLETED',
  /** Terminal: no refund; goods confirmed back with buyer (or abandoned before ship) */
  CLOSED = 'CLOSED',
}

/** Statuses that still count as an open RMA for the order (blocks new create). */
export const ACTIVE_RMA_STATUSES: RmaStatus[] = [
  RmaStatus.PENDING,
  RmaStatus.REQUESTED,
  RmaStatus.APPROVED,
  RmaStatus.RETURN_SHIPPED,
  RmaStatus.RETURN_RECEIVED,
  RmaStatus.RETURN_REJECTED,
  RmaStatus.DISPUTED,
  RmaStatus.REFUND_PENDING,
  RmaStatus.REFUND_SENT,
  RmaStatus.GOODS_RETURN_PENDING,
  RmaStatus.GOODS_RETURN_SHIPPED,
];
/** Terminal — do not block a new RMA if order is still eligible (e.g. CLOSED after abandon). */
export const TERMINAL_RMA_STATUSES: RmaStatus[] = [
  RmaStatus.REJECTED,
  RmaStatus.CLOSED,
  RmaStatus.COMPLETED,
];

/** Awaiting seller/admin first decision */
export const RMA_OPEN_REQUEST_STATUSES: RmaStatus[] = [
  RmaStatus.PENDING,
  RmaStatus.REQUESTED,
];

export function isRmaOpenRequest(status: RmaStatus): boolean {
  return RMA_OPEN_REQUEST_STATUSES.includes(status);
}
