import { OrderItem } from '../entities/order-item.entity';
import { Order } from '../entities/order.entity';
import { OrderStatusHistory } from '../entities/order-status-history.entity';
import { RmaRequest } from '../entities/rma-request.entity';
import { toRmaView } from '../rma/rma.mapper';
import {
  isAwaitingUnpaidProof,
  unpaidNoBillDueAt,
} from '../cancel/unpaid-no-bill';
import { toPaymentProofRetentionView } from '../proof-retention/proof-retention';
import { resolvePayable } from './payable-amount';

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
    /** C3a: the region the order was placed in (never changes). */
    regionCode: order.regionCode,
    subtotal: Number(order.subtotal),
    shippingFee: Number(order.shippingFee),
    total: Number(order.total),
    currency: order.currency,
    displayCurrency: order.displayCurrency,
    fxRate: order.fxRate != null ? Number(order.fxRate) : null,
    fxAsOf: order.fxAsOf,
    displayTotal: order.displayTotal != null ? Number(order.displayTotal) : null,
    /** R4: what the buyer pays (display currency, FX locked at order time). `total` is the internal TWD amount. */
    ...resolvePayable(order),
    paymentMethod: order.paymentMethod,
    paymentProofUrl: order.paymentProofUrl,
    paymentProofUploadedAt: order.paymentProofUploadedAt,
    paymentFirstProofAt: order.paymentFirstProofAt,
    paymentProofPurgedAt: order.paymentProofPurgedAt ?? null,
    paymentProofRetention: toPaymentProofRetentionView({
      url: order.paymentProofUrl,
      uploadedAt: order.paymentProofUploadedAt,
      purgedAt: order.paymentProofPurgedAt,
      order,
    }),
    paymentRejectedReason: order.paymentRejectedReason,
    paymentRejectCount: order.paymentRejectCount ?? 0,
    paymentDisputeReason: order.paymentDisputeReason,
    paymentProofHistory: (order.paymentProofHistory ?? []).map((entry) => ({
      url: entry.url,
      uploadedAt: entry.uploadedAt,
      rejectedReason: entry.rejectedReason,
      purgedAt: entry.purgedAt ?? null,
    })),
    paymentEscalatedAt: order.paymentEscalatedAt,
    fulfillmentEscalatedAt: order.fulfillmentEscalatedAt,
    shippingAddress: order.shippingAddress,
    note: order.note,
    cancelReason: order.cancelReason,
    paidAt: order.paidAt,
    deliveredAt: order.deliveredAt,
    /** MQ-01: typed in by an admin ("Nhập tay"). */
    manual: Boolean(order.manualCompletedAt),
    manualCompletedAt: order.manualCompletedAt ?? null,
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
    /** Set while PENDING with no bill — createdAt + 72 elapsed hours. */
    unpaidProofDueAt: isAwaitingUnpaidProof(order)
      ? unpaidNoBillDueAt(order.createdAt)
      : null,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}
