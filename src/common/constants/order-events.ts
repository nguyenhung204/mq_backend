export const ORDER_DELIVERED_EVENT = 'order.delivered';

/** Fired when order status reaches MLM_RANK_QUALIFY_ORDER_STATUS (default DELIVERED). */
export const ORDER_RANK_QUALIFY_EVENT = 'order.rank_qualify';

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
