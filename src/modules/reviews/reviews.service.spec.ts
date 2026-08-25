import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { ReviewStatus } from '../../common/constants/review-status';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { ReviewsService } from './reviews.service';

describe('ReviewsService', () => {
  const actor: AuthUser = {
    id: 'buyer-1',
    email: 'buyer@example.com',
    roles: [UserRole.BUYER],
    status: UserStatus.ACTIVE,
  };

  const seller: AuthUser = {
    id: 'seller-1',
    email: 'seller@example.com',
    roles: [UserRole.SELLER],
    status: UserStatus.ACTIVE,
  };

  const product = {
    id: 'prod-1',
    shopId: 'shop-1',
    title: 'Seed Mouse',
    ratingAvg: '0.00',
    reviewCount: 0,
  };

  let reviewsRepository: {
    findByBuyerAndProduct: jest.Mock;
    findDeliveredPurchase: jest.Mock;
    insert: jest.Mock;
    save: jest.Mock;
    findById: jest.Mock;
    recomputeProductAggregates: jest.Mock;
    listVisibleByProduct: jest.Mock;
    ratingBreakdown: jest.Mock;
  };
  let repliesRepository: {
    findByReviewId: jest.Mock;
    findByReviewIds: jest.Mock;
    upsert: jest.Mock;
    deleteByReviewId: jest.Mock;
  };
  let productsRepository: { findById: jest.Mock };
  let shopsRepository: {
    findById: jest.Mock;
    findByOwnerId: jest.Mock;
  };
  let usersService: { findById: jest.Mock; findByIds: jest.Mock };
  let notifications: { dispatch: jest.Mock };
  let audit: { info: jest.Mock };
  let service: ReviewsService;

  beforeEach(() => {
    reviewsRepository = {
      findByBuyerAndProduct: jest.fn().mockResolvedValue(null),
      findDeliveredPurchase: jest.fn().mockResolvedValue({ orderId: 'ord-1' }),
      insert: jest.fn().mockImplementation(async (data) => ({
        id: 'rev-1',
        images: [],
        status: ReviewStatus.VISIBLE,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      })),
      save: jest.fn().mockImplementation(async (r) => r),
      findById: jest.fn(),
      recomputeProductAggregates: jest.fn().mockResolvedValue(undefined),
      listVisibleByProduct: jest.fn(),
      ratingBreakdown: jest.fn().mockResolvedValue({
        1: 0,
        2: 0,
        3: 0,
        4: 0,
        5: 1,
      }),
    };
    repliesRepository = {
      findByReviewId: jest.fn().mockResolvedValue(null),
      findByReviewIds: jest.fn().mockResolvedValue(new Map()),
      upsert: jest.fn().mockResolvedValue({
        body: 'Thanks!',
        sellerId: seller.id,
        updatedAt: new Date(),
      }),
      deleteByReviewId: jest.fn(),
    };
    productsRepository = {
      findById: jest.fn().mockResolvedValue(product),
    };
    shopsRepository = {
      findById: jest.fn().mockResolvedValue({ id: 'shop-1', ownerId: seller.id }),
      findByOwnerId: jest.fn().mockResolvedValue({ id: 'shop-1', ownerId: seller.id }),
    };
    usersService = {
      findById: jest.fn().mockResolvedValue({ id: actor.id, fullName: 'Buyer' }),
      findByIds: jest.fn().mockResolvedValue([]),
    };
    notifications = { dispatch: jest.fn().mockResolvedValue({}) };
    audit = { info: jest.fn() };

    service = new ReviewsService(
      reviewsRepository as never,
      repliesRepository as never,
      {} as never,
      productsRepository as never,
      shopsRepository as never,
      usersService as never,
      notifications as never,
      audit as never,
    );
  });

  it('rejects create without delivered purchase', async () => {
    reviewsRepository.findDeliveredPurchase.mockResolvedValue(null);
    await expect(
      service.create(actor, 'prod-1', { rating: 5 }),
    ).rejects.toMatchObject({ code: 'REVIEW_NOT_ALLOWED' });
  });

  it('rejects second visible review', async () => {
    reviewsRepository.findByBuyerAndProduct.mockResolvedValue({
      id: 'rev-old',
      status: ReviewStatus.VISIBLE,
    });
    await expect(
      service.create(actor, 'prod-1', { rating: 4 }),
    ).rejects.toMatchObject({ code: 'REVIEW_ALREADY_EXISTS' });
  });

  it('creates review, recomputes aggregates, notifies shop owner', async () => {
    const result = await service.create(actor, 'prod-1', {
      rating: 5,
      comment: 'Great',
    });
    expect(result.data.rating).toBe(5);
    expect(reviewsRepository.recomputeProductAggregates).toHaveBeenCalledWith(
      'prod-1',
    );
    expect(notifications.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'REVIEW_NEW',
        context: expect.objectContaining({
          shopId: expect.any(String),
          title: 'New product review',
        }),
      }),
    );
  });

  it('forbids seller reply for another shop', async () => {
    reviewsRepository.findById.mockResolvedValue({
      id: 'rev-1',
      productId: 'prod-1',
      shopId: 'shop-other',
      status: ReviewStatus.VISIBLE,
      buyerId: actor.id,
    });
    shopsRepository.findByOwnerId.mockResolvedValue({
      id: 'shop-1',
      ownerId: seller.id,
    });
    await expect(
      service.upsertReply(seller, 'prod-1', 'rev-1', 'Nope'),
    ).rejects.toMatchObject({ code: 'REVIEW_REPLY_FORBIDDEN' });
  });

  it('notifies buyer on seller reply', async () => {
    reviewsRepository.findById.mockResolvedValue({
      id: 'rev-1',
      productId: 'prod-1',
      shopId: 'shop-1',
      status: ReviewStatus.VISIBLE,
      buyerId: actor.id,
    });
    await service.upsertReply(seller, 'prod-1', 'rev-1', 'Thanks!');
    expect(notifications.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'REVIEW_SELLER_REPLIED',
        context: expect.objectContaining({
          userId: actor.id,
          title: 'Seller replied to your review',
        }),
      }),
    );
  });

  it('hide drops aggregates via recompute', async () => {
    const admin: AuthUser = {
      id: 'admin-1',
      email: 'admin@example.com',
      roles: [UserRole.ADMIN],
      status: UserStatus.ACTIVE,
    };
    reviewsRepository.findById.mockResolvedValue({
      id: 'rev-1',
      productId: 'prod-1',
      shopId: 'shop-1',
      status: ReviewStatus.VISIBLE,
      buyerId: actor.id,
    });
    await service.hide(admin, 'rev-1', 'spam');
    expect(reviewsRepository.recomputeProductAggregates).toHaveBeenCalledWith(
      'prod-1',
    );
    expect(notifications.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'REVIEW_HIDDEN',
        context: expect.objectContaining({
          userId: actor.id,
          title: 'Your review was hidden',
        }),
      }),
    );
  });
});
