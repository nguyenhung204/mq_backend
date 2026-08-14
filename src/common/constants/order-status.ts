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
