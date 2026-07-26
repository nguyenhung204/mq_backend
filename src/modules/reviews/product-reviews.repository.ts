import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { OrderStatus } from '../../common/constants/order-status';
import { ReviewStatus } from '../../common/constants/review-status';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../common/pagination';
import { OrderItem } from '../orders/entities/order-item.entity';
import { Order } from '../orders/entities/order.entity';
import { Product } from '../products/entities/product.entity';
import { ProductReview } from './entities/product-review.entity';

export type InsertReviewData = {
  productId: string;
  shopId: string;
  buyerId: string;
  orderId: string;
  rating: number;
  comment: string | null;
  images?: string[];
  status?: ReviewStatus;
};

export type AdminReviewFilter = PaginationInput & {
  status?: ReviewStatus;
  productId?: string;
  shopId?: string;
};

@Injectable()
export class ProductReviewsRepository {
  constructor(
    @InjectRepository(ProductReview)
    private readonly orm: Repository<ProductReview>,
    @InjectRepository(Order)
    private readonly orders: Repository<Order>,
    @InjectRepository(Product)
    private readonly products: Repository<Product>,
  ) {}

  async findById(id: string): Promise<ProductReview | null> {
    return this.orm.findOne({ where: { id } });
  }

  async findByBuyerAndProduct(
    buyerId: string,
    productId: string,
  ): Promise<ProductReview | null> {
    return this.orm.findOne({ where: { buyerId, productId } });
  }

  async findDeliveredPurchase(
    buyerId: string,
    productId: string,
    preferredOrderId?: string,
  ): Promise<{ orderId: string } | null> {
    const qb = this.orders
      .createQueryBuilder('o')
      .innerJoin(OrderItem, 'oi', 'oi.order_id = o.id')
      .select('o.id', 'orderId')
      .where('o.buyer_id = :buyerId', { buyerId })
      .andWhere('o.status = :status', { status: OrderStatus.DELIVERED })
      .andWhere('oi.product_id = :productId', { productId })
      .orderBy('o.delivered_at', 'DESC', 'NULLS LAST')
      .addOrderBy('o.created_at', 'DESC')
      .limit(1);

    if (preferredOrderId) {
      qb.andWhere('o.id = :preferredOrderId', { preferredOrderId });
    }

    const row = await qb.getRawOne<{ orderId: string }>();
    return row?.orderId ? { orderId: row.orderId } : null;
  }

  async insert(data: InsertReviewData): Promise<ProductReview> {
    const row = this.orm.create({
      productId: data.productId,
      shopId: data.shopId,
      buyerId: data.buyerId,
      orderId: data.orderId,
      rating: data.rating,
      comment: data.comment,
      images: data.images ?? [],
      status: data.status ?? ReviewStatus.VISIBLE,
    });
    return this.orm.save(row);
  }

  async save(review: ProductReview): Promise<ProductReview> {
    return this.orm.save(review);
  }

  async listVisibleByProduct(
    productId: string,
    pagination: PaginationInput,
  ): Promise<PaginatedResult<ProductReview>> {
    const { skip, take } = getSkipTake(pagination);
    const [items, total] = await this.orm.findAndCount({
      where: { productId, status: ReviewStatus.VISIBLE },
      order: { createdAt: 'DESC' },
      skip,
      take,
    });
    return {
      items,
      total,
      page: pagination.page,
      pageSize: pagination.pageSize,
    };
  }

  async listAdmin(
    filter: AdminReviewFilter,
  ): Promise<PaginatedResult<ProductReview>> {
    const { skip, take } = getSkipTake(filter);
    const qb = this.orm.createQueryBuilder('r').orderBy('r.created_at', 'DESC');
    if (filter.status) {
      qb.andWhere('r.status = :status', { status: filter.status });
    }
    if (filter.productId) {
      qb.andWhere('r.product_id = :productId', { productId: filter.productId });
    }
    if (filter.shopId) {
      qb.andWhere('r.shop_id = :shopId', { shopId: filter.shopId });
    }
    const [items, total] = await qb.skip(skip).take(take).getManyAndCount();
    return {
      items,
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }

  async ratingBreakdown(
    productId: string,
  ): Promise<Record<1 | 2 | 3 | 4 | 5, number>> {
    const rows = await this.orm
      .createQueryBuilder('r')
      .select('r.rating', 'rating')
      .addSelect('COUNT(*)', 'count')
      .where('r.product_id = :productId', { productId })
      .andWhere('r.status = :status', { status: ReviewStatus.VISIBLE })
      .groupBy('r.rating')
      .getRawMany<{ rating: string; count: string }>();

    const breakdown: Record<1 | 2 | 3 | 4 | 5, number> = {
      1: 0,
      2: 0,
      3: 0,
      4: 0,
      5: 0,
    };
    for (const row of rows) {
      const rating = Number(row.rating) as 1 | 2 | 3 | 4 | 5;
      if (rating >= 1 && rating <= 5) {
        breakdown[rating] = Number(row.count);
      }
    }
    return breakdown;
  }

  async listFeatured(input: {
    minRating: number;
    limit: number;
  }): Promise<ProductReview[]> {
    return this.orm
      .createQueryBuilder('r')
      .where('r.status = :status', { status: ReviewStatus.VISIBLE })
      .andWhere('r.rating >= :minRating', { minRating: input.minRating })
      .andWhere('r.comment IS NOT NULL')
      .andWhere("TRIM(r.comment) <> ''")
      .orderBy('r.rating', 'DESC')
      .addOrderBy('r.created_at', 'DESC')
      .take(input.limit)
      .getMany();
  }

  async recomputeProductAggregates(productId: string): Promise<void> {
    const raw = await this.orm
      .createQueryBuilder('r')
      .select('COALESCE(AVG(r.rating), 0)', 'avg')
      .addSelect('COUNT(*)', 'count')
      .where('r.product_id = :productId', { productId })
      .andWhere('r.status = :status', { status: ReviewStatus.VISIBLE })
      .getRawOne<{ avg: string; count: string }>();

    const ratingAvg = Number(raw?.avg ?? 0).toFixed(2);
    const reviewCount = Number(raw?.count ?? 0);
    await this.products.update(
      { id: productId },
      { ratingAvg, reviewCount },
    );
  }

  async softDeleteByBuyerId(buyerId: string): Promise<string[]> {
    const reviews = await this.orm.find({
      where: { buyerId },
      select: ['id', 'productId', 'status'],
    });
    const productIds = new Set<string>();
    for (const review of reviews) {
      if (review.status !== ReviewStatus.DELETED) {
        review.status = ReviewStatus.DELETED;
        await this.orm.save(review);
        productIds.add(review.productId);
      }
    }
    return [...productIds];
  }
}
