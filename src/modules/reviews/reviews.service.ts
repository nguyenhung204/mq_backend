import { Injectable } from '@nestjs/common';
import { NotificationType } from '../../common/constants/notification-type';
import { Permission, PermissionScope } from '../../common/constants/permissions';
import { ReviewStatus } from '../../common/constants/review-status';
import { REVIEW_IMAGE_MAX_COUNT } from '../../common/constants/review.constants';
import { UserRole } from '../../common/constants/user-role';
import {
  ForbiddenActionException,
  ProductNotFoundException,
  ReviewAlreadyExistsException,
  ReviewImageLimitException,
  ReviewNotAllowedException,
  ReviewNotFoundException,
  ReviewReplyForbiddenException,
} from '../../common/errors/domain.exceptions';
import { PaginationInput, toPaginatedData } from '../../common/pagination';
import { resolvePermissionScope } from '../../common/rbac/role-permission.matrix';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { NotificationCenter } from '../notifications/notification-center.service';
import { ProductsRepository } from '../products/catalog/products.repository';
import { ShopsRepository } from '../shops/shops.repository';
import { UsersService } from '../users/users.service';
import { CreateReviewDto } from './dto/create-review.dto';
import { UpdateReviewDto } from './dto/update-review.dto';
import { ProductReview } from './entities/product-review.entity';
import { ProductReviewRepliesRepository } from './product-review-replies.repository';
import {
  AdminReviewFilter,
  ProductReviewsRepository,
} from './product-reviews.repository';
import { ReviewImageService } from './review-image.service';
import { toFeaturedReviewView, toReviewView } from './reviews.mapper';

@Injectable()
export class ReviewsService {
  constructor(
    private readonly reviewsRepository: ProductReviewsRepository,
    private readonly repliesRepository: ProductReviewRepliesRepository,
    private readonly reviewImageService: ReviewImageService,
    private readonly productsRepository: ProductsRepository,
    private readonly shopsRepository: ShopsRepository,
    private readonly usersService: UsersService,
    private readonly notificationCenter: NotificationCenter,
    private readonly audit: AuditLogger,
  ) {}

  async create(actor: AuthUser, productId: string, dto: CreateReviewDto) {
    this.assertScope(actor.roles, Permission.CREATE_REVIEW, PermissionScope.SELF);

    const product = await this.productsRepository.findById(productId);
    if (!product) {
      throw new ProductNotFoundException();
    }

    const existing = await this.reviewsRepository.findByBuyerAndProduct(
      actor.id,
      productId,
    );
    if (existing && existing.status !== ReviewStatus.DELETED) {
      throw new ReviewAlreadyExistsException();
    }

    const purchase = await this.reviewsRepository.findDeliveredPurchase(
      actor.id,
      productId,
      dto.orderId,
    );
    if (!purchase) {
      throw new ReviewNotAllowedException();
    }

    let review: ProductReview;
    if (existing?.status === ReviewStatus.DELETED) {
      existing.rating = dto.rating;
      existing.comment = dto.comment?.trim() || null;
      existing.orderId = purchase.orderId;
      existing.shopId = product.shopId;
      existing.status = ReviewStatus.VISIBLE;
      existing.images = [];
      review = await this.reviewsRepository.save(existing);
    } else {
      review = await this.reviewsRepository.insert({
        productId,
        shopId: product.shopId,
        buyerId: actor.id,
        orderId: purchase.orderId,
        rating: dto.rating,
        comment: dto.comment?.trim() || null,
      });
    }

    await this.reviewsRepository.recomputeProductAggregates(productId);
    this.audit.info({
      action: 'product.review.create',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'product_review',
      resourceId: review.id,
      after: { rating: review.rating, productId },
    });

    const shop = await this.shopsRepository.findById(product.shopId);
    if (shop?.ownerId) {
      await this.notificationCenter.dispatch({
        type: NotificationType.REVIEW_NEW,
        meta: {
          productId: product.id,
          shopId: product.shopId,
          reviewId: review.id,
        },
        context: {
          shopId: product.shopId,
          title: 'New product review',
          body: `${review.rating}★ on "${product.title}"`,
        },
      });
    }

    return {
      message: 'Review created successfully',
      data: toReviewView(review, {
        id: actor.id,
        fullName: (await this.usersService.findById(actor.id))?.fullName ?? null,
      }),
    };
  }

  async update(
    actor: AuthUser,
    productId: string,
    reviewId: string,
    dto: UpdateReviewDto,
  ) {
    this.assertScope(actor.roles, Permission.CREATE_REVIEW, PermissionScope.SELF);
    const review = await this.requireOwnedReview(actor.id, productId, reviewId);

    if (dto.rating != null) {
      review.rating = dto.rating;
    }
    if (dto.comment !== undefined) {
      review.comment =
        dto.comment == null ? null : String(dto.comment).trim() || null;
    }
    const saved = await this.reviewsRepository.save(review);
    await this.reviewsRepository.recomputeProductAggregates(productId);

    this.audit.info({
      action: 'product.review.update',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'product_review',
      resourceId: saved.id,
      after: { rating: saved.rating },
    });

    const reply = await this.repliesRepository.findByReviewId(saved.id);
    return {
      message: 'Review updated successfully',
      data: toReviewView(
        saved,
        {
          id: actor.id,
          fullName:
            (await this.usersService.findById(actor.id))?.fullName ?? null,
        },
        reply,
      ),
    };
  }

  async remove(actor: AuthUser, productId: string, reviewId: string) {
    this.assertScope(actor.roles, Permission.CREATE_REVIEW, PermissionScope.SELF);
    const review = await this.requireOwnedReview(actor.id, productId, reviewId);
    if (review.status === ReviewStatus.HIDDEN) {
      // P6: delete + re-create would reset a moderator's HIDDEN to VISIBLE.
      throw new ReviewNotAllowedException(
        'This review was hidden by a moderator and cannot be deleted',
      );
    }
    review.status = ReviewStatus.DELETED;
    await this.reviewsRepository.save(review);
    await this.reviewsRepository.recomputeProductAggregates(productId);

    this.audit.info({
      action: 'product.review.delete',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'product_review',
      resourceId: review.id,
    });

    return { message: 'Review deleted successfully', data: { id: review.id } };
  }

  async uploadImages(
    actor: AuthUser,
    productId: string,
    reviewId: string,
    files: Express.Multer.File[] | undefined,
  ) {
    this.assertScope(actor.roles, Permission.CREATE_REVIEW, PermissionScope.SELF);
    const review = await this.requireOwnedReview(actor.id, productId, reviewId);
    const current = review.images ?? [];
    const remaining = REVIEW_IMAGE_MAX_COUNT - current.length;
    if (remaining <= 0) {
      throw new ReviewImageLimitException(
        `Maximum of ${REVIEW_IMAGE_MAX_COUNT} images already uploaded`,
      );
    }
    const urls = await this.reviewImageService.uploadMany(
      review.id,
      files,
      remaining,
    );
    review.images = [...current, ...urls];
    const saved = await this.reviewsRepository.save(review);

    this.audit.info({
      action: 'product.review.images.upload',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'product_review',
      resourceId: saved.id,
      meta: { added: urls.length },
    });

    const reply = await this.repliesRepository.findByReviewId(saved.id);
    return {
      message: 'Review images uploaded successfully',
      data: toReviewView(
        saved,
        {
          id: actor.id,
          fullName:
            (await this.usersService.findById(actor.id))?.fullName ?? null,
        },
        reply,
      ),
    };
  }

  async listPublic(productId: string, pagination: PaginationInput) {
    const product = await this.productsRepository.findById(productId);
    if (!product) {
      throw new ProductNotFoundException();
    }
    const result = await this.reviewsRepository.listVisibleByProduct(
      productId,
      pagination,
    );
    const buyerIds = [...new Set(result.items.map((r) => r.buyerId))];
    const buyers = await this.usersService.findByIds(buyerIds);
    const buyerMap = new Map(buyers.map((u) => [u.id, u]));
    const replies = await this.repliesRepository.findByReviewIds(
      result.items.map((r) => r.id),
    );

    return {
      message: 'Reviews retrieved successfully',
      data: toPaginatedData(
        result.items.map((review) =>
          toReviewView(
            review,
            {
              id: review.buyerId,
              fullName: buyerMap.get(review.buyerId)?.fullName ?? null,
            },
            replies.get(review.id),
          ),
        ),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async summary(productId: string) {
    const product = await this.productsRepository.findById(productId);
    if (!product) {
      throw new ProductNotFoundException();
    }
    const breakdown = await this.reviewsRepository.ratingBreakdown(productId);
    return {
      message: 'Review summary retrieved successfully',
      data: {
        ratingAvg: Number(product.ratingAvg ?? 0),
        reviewCount: product.reviewCount ?? 0,
        breakdown,
      },
    };
  }

  async listFeatured(input: { minRating: number; limit: number }) {
    const reviews = await this.reviewsRepository.listFeatured(input);
    const buyerIds = [...new Set(reviews.map((r) => r.buyerId))];
    const productIds = [...new Set(reviews.map((r) => r.productId))];
    const [buyers, products, replies] = await Promise.all([
      this.usersService.findByIds(buyerIds),
      this.productsRepository.findByIds(productIds),
      this.repliesRepository.findByReviewIds(reviews.map((r) => r.id)),
    ]);
    const buyerMap = new Map(buyers.map((u) => [u.id, u]));
    const productMap = new Map(products.map((p) => [p.id, p]));

    return {
      message: 'Featured reviews retrieved successfully',
      data: reviews.map((review) => {
        const product = productMap.get(review.productId);
        return toFeaturedReviewView(
          review,
          {
            id: review.buyerId,
            fullName: buyerMap.get(review.buyerId)?.fullName ?? null,
          },
          {
            id: product?.id ?? review.productId,
            title: product?.title ?? 'Product',
            images: product?.images ?? [],
            ratingAvg: product?.ratingAvg ?? 0,
            reviewCount: product?.reviewCount ?? 0,
          },
          replies.get(review.id),
        );
      }),
    };
  }

  async upsertReply(
    actor: AuthUser,
    productId: string,
    reviewId: string,
    body: string,
  ) {
    this.assertCanReply(actor.roles);
    const review = await this.requireReviewForProduct(productId, reviewId);
    if (review.status === ReviewStatus.DELETED) {
      throw new ReviewNotFoundException();
    }
    await this.assertShopSeller(actor, review.shopId);

    const reply = await this.repliesRepository.upsert(
      review.id,
      actor.id,
      body.trim(),
    );

    this.audit.info({
      action: 'product.review.reply',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'product_review',
      resourceId: review.id,
    });

    const product = await this.productsRepository.findById(productId);
    await this.notificationCenter.dispatch({
      type: NotificationType.REVIEW_SELLER_REPLIED,
      meta: {
        productId: review.productId,
        shopId: review.shopId,
        reviewId: review.id,
      },
      context: {
        userId: review.buyerId,
        title: 'Seller replied to your review',
        body: product?.title
          ? `Seller replied on "${product.title}"`
          : 'Seller replied to your review',
      },
    });

    return {
      message: 'Review reply saved successfully',
      data: {
        body: reply.body,
        sellerId: reply.sellerId,
        updatedAt: reply.updatedAt,
      },
    };
  }

  async deleteReply(actor: AuthUser, productId: string, reviewId: string) {
    this.assertCanReply(actor.roles);
    const review = await this.requireReviewForProduct(productId, reviewId);
    await this.assertShopSeller(actor, review.shopId);
    await this.repliesRepository.deleteByReviewId(review.id);

    this.audit.info({
      action: 'product.review.reply.delete',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'product_review',
      resourceId: review.id,
    });

    return { message: 'Review reply deleted successfully', data: { reviewId } };
  }

  async listAdmin(filter: AdminReviewFilter) {
    const result = await this.reviewsRepository.listAdmin(filter);
    const buyerIds = [...new Set(result.items.map((r) => r.buyerId))];
    const shopIds = [...new Set(result.items.map((r) => r.shopId))];
    const productIds = [...new Set(result.items.map((r) => r.productId))];

    const [buyers, shops, products, replies] = await Promise.all([
      this.usersService.findByIds(buyerIds),
      this.shopsRepository.findByIds(shopIds),
      this.productsRepository.findByIds(productIds),
      this.repliesRepository.findByReviewIds(result.items.map((r) => r.id)),
    ]);

    const buyerMap = new Map(buyers.map((u) => [u.id, u]));
    const shopMap = new Map(shops.map((s) => [s.id, s]));
    const productMap = new Map(products.map((p) => [p.id, p]));

    // Fetch seller (shop owner) names
    const ownerIds = [...new Set(shops.map((s) => s.ownerId))];
    const owners = await this.usersService.findByIds(ownerIds);
    const ownerMap = new Map(owners.map((u) => [u.id, u]));

    return {
      message: 'Admin reviews retrieved successfully',
      data: toPaginatedData(
        result.items.map((review) => {
          const shop = shopMap.get(review.shopId);
          const product = productMap.get(review.productId);
          const owner = shop ? ownerMap.get(shop.ownerId) : undefined;
          return {
            ...toReviewView(
              review,
              {
                id: review.buyerId,
                fullName: buyerMap.get(review.buyerId)?.fullName ?? null,
              },
              replies.get(review.id),
              true,
            ),
            shopName: shop?.name ?? null,
            sellerName: owner?.fullName ?? null,
            productName: product?.title ?? null,
          };
        }),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async hide(actor: AuthUser, reviewId: string, reason?: string) {
    this.assertScope(
      actor.roles,
      Permission.MODERATE_REVIEW,
      PermissionScope.ALL,
    );
    const review = await this.reviewsRepository.findById(reviewId);
    if (!review || review.status === ReviewStatus.DELETED) {
      throw new ReviewNotFoundException();
    }
    review.status = ReviewStatus.HIDDEN;
    await this.reviewsRepository.save(review);
    await this.reviewsRepository.recomputeProductAggregates(review.productId);

    this.audit.info({
      action: 'admin.review.hide',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'product_review',
      resourceId: review.id,
      reason,
    });

    await this.notificationCenter.dispatch({
      type: NotificationType.REVIEW_HIDDEN,
      meta: {
        productId: review.productId,
        shopId: review.shopId,
        reviewId: review.id,
      },
      context: {
        userId: review.buyerId,
        title: 'Your review was hidden',
        body: reason?.trim() || 'Your review was hidden by an administrator',
      },
    });

    return {
      message: 'Review hidden successfully',
      data: { id: review.id, status: review.status },
    };
  }

  async unhide(actor: AuthUser, reviewId: string) {
    this.assertScope(
      actor.roles,
      Permission.MODERATE_REVIEW,
      PermissionScope.ALL,
    );
    const review = await this.reviewsRepository.findById(reviewId);
    if (!review || review.status === ReviewStatus.DELETED) {
      throw new ReviewNotFoundException();
    }
    review.status = ReviewStatus.VISIBLE;
    await this.reviewsRepository.save(review);
    await this.reviewsRepository.recomputeProductAggregates(review.productId);

    this.audit.info({
      action: 'admin.review.unhide',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'product_review',
      resourceId: review.id,
    });

    await this.notificationCenter.dispatch({
      type: NotificationType.REVIEW_UNHIDDEN,
      meta: {
        productId: review.productId,
        shopId: review.shopId,
        reviewId: review.id,
      },
      context: {
        userId: review.buyerId,
        title: 'Your review is visible again',
        body: 'An administrator made your review visible again',
      },
    });

    return {
      message: 'Review unhidden successfully',
      data: { id: review.id, status: review.status },
    };
  }

  private async requireOwnedReview(
    buyerId: string,
    productId: string,
    reviewId: string,
  ): Promise<ProductReview> {
    const review = await this.requireReviewForProduct(productId, reviewId);
    if (review.buyerId !== buyerId || review.status === ReviewStatus.DELETED) {
      throw new ReviewNotFoundException();
    }
    return review;
  }

  private async requireReviewForProduct(
    productId: string,
    reviewId: string,
  ): Promise<ProductReview> {
    const review = await this.reviewsRepository.findById(reviewId);
    if (!review || review.productId !== productId) {
      throw new ReviewNotFoundException();
    }
    return review;
  }

  private async assertShopSeller(actor: AuthUser, shopId: string) {
    const scope = resolvePermissionScope(actor.roles, Permission.REPLY_REVIEW);
    if (scope === PermissionScope.ALL) {
      return;
    }
    if (scope !== PermissionScope.SHOP) {
      throw new ReviewReplyForbiddenException();
    }
    const shop = await this.shopsRepository.findByOwnerId(actor.id);
    // another shop's review answers like an unknown id
    if (!shop || shop.id !== shopId) {
      throw new ReviewNotFoundException();
    }
  }

  private assertCanReply(roles: UserRole[]) {
    const scope = resolvePermissionScope(roles, Permission.REPLY_REVIEW);
    if (scope === PermissionScope.NONE) {
      throw new ForbiddenActionException();
    }
  }

  private assertScope(
    roles: UserRole[],
    permission: Permission,
    _min: PermissionScope,
  ) {
    const scope = resolvePermissionScope(roles, permission);
    if (scope === PermissionScope.NONE) {
      throw new ForbiddenActionException();
    }
  }
}
