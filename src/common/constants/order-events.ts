export const ORDER_DELIVERED_EVENT = 'order.delivered';

/** Fired when order status reaches MLM_RANK_QUALIFY_ORDER_STATUS (default DELIVERED). */
export const ORDER_RANK_QUALIFY_EVENT = 'order.rank_qualify';

/** Fired when order is marked REFUNDED (RMA complete) — commission reversal. */
export const ORDER_REFUNDED_EVENT = 'order.refunded';

export interface OrderDeliveredPayload {
  orderId: string;
  buyerId: string;
  shopId: string;
  subtotal: string;
}

export interface OrderRankQualifyPayload {
  orderId: string;
  buyerId: string;
  status: string;
}

export interface OrderRefundedPayload {
  orderId: string;
  buyerId: string;
  shopId: string;
}
