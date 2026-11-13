import { RmaRequest } from '../entities/rma-request.entity';
import { toProofRetentionView } from '../proof-retention/proof-retention';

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
    evidencePurgedCount: rma.evidencePurgedCount ?? 0,
    bankInfo: rma.bankInfo,
    refundAmount: rma.refundAmount ?? null,
    refundCurrency: rma.refundCurrency ?? null,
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
    refundProofPurgedAt: rma.refundProofPurgedAt ?? null,
    refundProofRetention: toProofRetentionView({
      url: rma.refundProofUrl,
      uploadedAt: rma.refundProofUploadedAt,
      purgedAt: rma.refundProofPurgedAt,
    }),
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
