import { RmaRequest } from '../entities/rma-request.entity';

export interface RmaViewMeta {
  orderName?: string | null;
  buyerName?: string | null;
  shopName?: string | null;
}

export function toRmaView(rma: RmaRequest, meta?: RmaViewMeta) {
  return {
    id: rma.id,
    orderId: rma.orderId,
    orderName: meta?.orderName ?? null,
    buyerId: rma.buyerId,
    buyerName: meta?.buyerName ?? null,
    shopId: rma.shopId,
    shopName: meta?.shopName ?? null,
    status: rma.status,
    reason: rma.reason,
    evidenceUrls: rma.evidenceUrls ?? [],
    bankInfo: rma.bankInfo,
    reviewerId: rma.reviewerId,
    reviewNote: rma.reviewNote,
    decidedAt: rma.decidedAt,
    createdAt: rma.createdAt,
    updatedAt: rma.updatedAt,
  };
}
