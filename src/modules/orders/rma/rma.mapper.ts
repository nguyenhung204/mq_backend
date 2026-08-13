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
    returnTrackingCode: rma.returnTrackingCode,
    returnCarrier: rma.returnCarrier,
    returnShippedAt: rma.returnShippedAt,
    returnReceivedAt: rma.returnReceivedAt,
    inspectionNote: rma.inspectionNote,
    disputeReason: rma.disputeReason,
    disputedAt: rma.disputedAt,
    statusChangedAt: rma.statusChangedAt,
    escalatedAt: rma.escalatedAt,
    refundProofUrl: rma.refundProofUrl,
    refundProofUploadedAt: rma.refundProofUploadedAt,
    goodsReturnTrackingCode: rma.goodsReturnTrackingCode,
    goodsReturnCarrier: rma.goodsReturnCarrier,
    goodsReturnShippedAt: rma.goodsReturnShippedAt,
    goodsReturnConfirmedAt: rma.goodsReturnConfirmedAt,
    goodsReturnIssueNote: rma.goodsReturnIssueNote,
    goodsReturnIssueAt: rma.goodsReturnIssueAt,
    createdAt: rma.createdAt,
    updatedAt: rma.updatedAt,
  };
}
