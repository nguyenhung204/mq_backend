import { OrderItem } from '../entities/order-item.entity';
import { Order } from '../entities/order.entity';
import { OrderStatusHistory } from '../entities/order-status-history.entity';
import { RmaRequest } from '../entities/rma-request.entity';
import { toRmaView } from '../rma/rma.mapper';

export function toOrderItemView(item: OrderItem) {
  return {
    id: item.id,
    variantId: item.variantId,
    productId: item.productId,
    sku: item.sku,
    titleSnapshot: item.titleSnapshot,
    imageSnapshot: item.imageSnapshot,
    unitPrice: Number(item.unitPrice),
    quantity: item.quantity,
    lineTotal: Number(item.lineTotal),
  };
}

export function buildOrderDisplayName(items: OrderItem[]): string {
  if (items.length === 0) return '';
  const first = items[0].titleSnapshot;
  if (items.length === 1) return first;
  return `${first} và ${items.length - 1} sản phẩm khác`;
}

export function toOrderView(
  order: Order,
  items: OrderItem[],
  history?: OrderStatusHistory[],
  rma?: RmaRequest | null,
  meta?: {
    buyerName?: string | null;
    shopName?: string | null;
    /** Only on goods-return path so buyer can email the shop. */
    shopOwnerEmail?: string | null;
  },
) {
  return {
    id: order.id,
    code: order.code,
    displayName: buildOrderDisplayName(items),
    buyerId: order.buyerId,
    buyerName: meta?.buyerName ?? null,
    shopId: order.shopId,
    shopName: meta?.shopName ?? null,
    shopOwnerEmail: meta?.shopOwnerEmail ?? null,
    status: order.status,
    subtotal: Number(order.subtotal),
    shippingFee: Number(order.shippingFee),
    total: Number(order.total),
    currency: order.currency,
    displayCurrency: order.displayCurrency,
    fxRate: order.fxRate != null ? Number(order.fxRate) : null,
    fxAsOf: order.fxAsOf,
    displayTotal: order.displayTotal != null ? Number(order.displayTotal) : null,
    paymentMethod: order.paymentMethod,
    paymentProofUrl: order.paymentProofUrl,
    paymentProofUploadedAt: order.paymentProofUploadedAt,
    paymentFirstProofAt: order.paymentFirstProofAt,
    paymentRejectedReason: order.paymentRejectedReason,
    paymentRejectCount: order.paymentRejectCount ?? 0,
    paymentDisputeReason: order.paymentDisputeReason,
    paymentProofHistory: order.paymentProofHistory ?? [],
    paymentEscalatedAt: order.paymentEscalatedAt,
    fulfillmentEscalatedAt: order.fulfillmentEscalatedAt,
    shippingAddress: order.shippingAddress,
    note: order.note,
    cancelReason: order.cancelReason,
    paidAt: order.paidAt,
    deliveredAt: order.deliveredAt,
    salesEligibleAt: order.salesEligibleAt,
    items: items.map(toOrderItemView),
    history: history?.map((h) => ({
      id: h.id,
      fromStatus: h.fromStatus,
      toStatus: h.toStatus,
      actorId: h.actorId,
      note: h.note,
      createdAt: h.createdAt,
    })),
    /** Populated on detail; list responses leave null (no N+1). */
    rma: rma ? toRmaView(rma) : null,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}
