import { ProductReview } from './entities/product-review.entity';
import { ProductReviewReply } from './entities/product-review-reply.entity';

export type ReviewBuyerView = {
  id: string;
  fullName: string | null;
};

export function toReviewView(
  review: ProductReview,
  buyer: ReviewBuyerView,
  reply?: ProductReviewReply | null,
  includeStatus = false,
) {
  return {
    id: review.id,
    productId: review.productId,
    shopId: review.shopId,
    rating: review.rating,
    comment: review.comment,
    images: review.images ?? [],
    createdAt: review.createdAt,
    updatedAt: review.updatedAt,
    buyer: {
      id: buyer.id,
      fullName: buyer.fullName,
    },
    reply: reply
      ? {
          body: reply.body,
          sellerId: reply.sellerId,
          updatedAt: reply.updatedAt,
        }
      : null,
    ...(includeStatus ? { status: review.status, orderId: review.orderId } : {}),
  };
}
