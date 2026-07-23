import { RmaRequest } from '../entities/rma-request.entity';

export function toRmaView(rma: RmaRequest) {
  return {
    id: rma.id,
    orderId: rma.orderId,
    buyerId: rma.buyerId,
    shopId: rma.shopId,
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
