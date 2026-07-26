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

export function toFeaturedReviewView(
  review: ProductReview,
  buyer: ReviewBuyerView,
  product: {
    id: string;
    title: string;
    images: string[] | null;
    ratingAvg: string | number | null;
    reviewCount: number | null;
  },
  reply?: ProductReviewReply | null,
) {
  return {
    ...toReviewView(review, buyer, reply),
    product: {
      id: product.id,
      title: product.title,
      thumbnailUrl: product.images?.[0] ?? null,
      ratingAvg: Number(product.ratingAvg ?? 0),
      reviewCount: product.reviewCount ?? 0,
    },
  };
}
