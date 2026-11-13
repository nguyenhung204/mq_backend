export enum OrderStatus {
  PENDING = 'PENDING',
  PAID = 'PAID',
  CONFIRMED = 'CONFIRMED',
  PACKED = 'PACKED',
  SHIPPED = 'SHIPPED',
  DELIVERED = 'DELIVERED',
  CANCELLED = 'CANCELLED',
  REFUND_APPROVED = 'REFUND_APPROVED',
  REFUNDED = 'REFUNDED',
}

/** Statuses that may still be cancelled (before ship). */
export const CANCELLABLE_ORDER_STATUSES: readonly OrderStatus[] = [
  OrderStatus.PENDING,
  OrderStatus.PAID,
  OrderStatus.CONFIRMED,
  OrderStatus.PACKED,
] as const;

/**
 * Buyer and seller may cancel only before the buyer's payment is accepted.
 * Once PAID the buyer's money is with the seller (off-platform), so only staff
 * (CANCEL_ORDER with ALL/APPROVE scope) may cancel, and a refund obligation is
 * recorded.
 */
export const SELF_SERVICE_CANCELLABLE_ORDER_STATUSES: readonly OrderStatus[] = [
  OrderStatus.PENDING,
] as const;

/** Cancelling from these statuses leaves the seller owing a refund. */
export const REFUND_OBLIGATION_ORDER_STATUSES: readonly OrderStatus[] = [
  OrderStatus.PAID,
  OrderStatus.CONFIRMED,
  OrderStatus.PACKED,
] as const;

export function canCancelOrderStatus(
  status: OrderStatus | string,
  isStaff: boolean,
): boolean {
  const allowed = isStaff
    ? CANCELLABLE_ORDER_STATUSES
    : SELF_SERVICE_CANCELLABLE_ORDER_STATUSES;
  return allowed.includes(status as OrderStatus);
}

/** Seller/staff may PATCH forward to these. */
export const SHIPPING_PROGRESS_STATUSES: readonly OrderStatus[] = [
  OrderStatus.CONFIRMED,
  OrderStatus.PACKED,
  OrderStatus.SHIPPED,
  OrderStatus.DELIVERED,
] as const;

/**
 * Allowed single-step forward transitions for shipping progress.
 * PENDING has no shipping path — OFF_PLATFORM/COD must reach PAID via
 * payment confirm (seller/admin) before CONFIRMED. MOCK starts at PAID.
 */
export const ORDER_STATUS_TRANSITIONS: Readonly<
  Partial<Record<OrderStatus, readonly OrderStatus[]>>
> = {
  [OrderStatus.PENDING]: [],
  [OrderStatus.PAID]: [OrderStatus.CONFIRMED],
  [OrderStatus.CONFIRMED]: [OrderStatus.PACKED],
  [OrderStatus.PACKED]: [OrderStatus.SHIPPED],
  [OrderStatus.SHIPPED]: [OrderStatus.DELIVERED],
};

export function canTransitionOrderStatus(
  from: OrderStatus,
  to: OrderStatus,
): boolean {
  const allowed = ORDER_STATUS_TRANSITIONS[from];
  return allowed?.includes(to) ?? false;
}
