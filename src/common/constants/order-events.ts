export const ORDER_DELIVERED_EVENT = 'order.delivered';

export interface OrderDeliveredPayload {
  orderId: string;
  buyerId: string;
  shopId: string;
  subtotal: string;
}
