export const ORDER_DELIVERED_EVENT = 'order.delivered';

/**
 * Fired when order is sales-eligible: paid + delivered + RMA window passed +
 * no active RMA. Used for referral credit, settlement insert, rank qualify.
 */
export const ORDER_SALES_ELIGIBLE_EVENT = 'order.sales_eligible';

/** Fired when order becomes sales-eligible (PV / rank promotion). */
export const ORDER_RANK_QUALIFY_EVENT = 'order.rank_qualify';

/**
 * Fired AFTER the transaction that completed a refund committed (full or partial,
 * C1-1): commissions are reversed in proportion to the cumulative refund.
 */
export const ORDER_REFUNDED_EVENT = 'order.refunded';

export interface OrderDeliveredPayload {
  orderId: string;
  buyerId: string;
  shopId: string;
  subtotal: string;
}

export interface OrderSalesEligiblePayload {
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
  /** The RMA whose completion fired this (audit only; amounts are read from the DB). */
  rmaId?: string;
}

/** C4: emitted right after a REFERRAL commission was credited to the owner of the buyer's sub-account (payload: OrderSalesEligiblePayload). */
export const SUB_ACCOUNT_REFERRAL_EVENT = 'commission.referral.sub_account_owner';
