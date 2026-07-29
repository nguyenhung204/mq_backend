import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { OrderStatus } from '../../common/constants/order-status';
import { Order } from '../orders/entities/order.entity';
import { OrderItem } from '../orders/entities/order-item.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { Variant } from '../inventory/entities/variant.entity';
import { Product } from '../products/entities/product.entity';

export type RevenueGroupBy = 'day' | 'week' | 'month';

export interface RevenueResult {
  revenue: string;
  orderCount: number;
}

export interface RevenueTimePoint {
  date: string; // ISO date string (start of period)
  revenue: string;
  orderCount: number;
}

export interface OrderStatusCount {
  status: OrderStatus;
  count: number;
}

export interface LowStockItem {
  variantId: string;
  sku: string;
  productTitle: string;
  availableStock: number;
  reservedStock: number;
  sellingPrice: string;
}

export interface TopProductItem {
  productId: string;
  title: string;
  totalQuantity: number;
  totalRevenue: string;
  thumbnailUrl: string | null;
}

export interface RmaRateResult {
  totalRma: number;
  totalDelivered: number;
  rmaRatePercent: number | null; // null if no delivered orders
}

@Injectable()
export class SellerDashboardRepository {
  constructor(
    @InjectRepository(Order)
    private readonly orders: Repository<Order>,
    @InjectRepository(OrderItem)
    private readonly orderItems: Repository<OrderItem>,
    @InjectRepository(RmaRequest)
    private readonly rma: Repository<RmaRequest>,
    @InjectRepository(Variant)
    private readonly variants: Repository<Variant>,
    @InjectRepository(Product)
    private readonly products: Repository<Product>,
  ) {}

  /**
   * Total revenue (sum of subtotal) for delivered orders in a date range.
   */
  async revenueInRange(
    shopId: string,
    from: Date,
    to: Date,
  ): Promise<RevenueResult> {
    const row = await this.orders
      .createQueryBuilder('o')
      .select('COALESCE(SUM(o.subtotal::numeric), 0)', 'revenue')
      .addSelect('COUNT(*)::int', 'orderCount')
      .where('o.shop_id = :shopId', { shopId })
      .andWhere('o.status = :status', { status: OrderStatus.DELIVERED })
      .andWhere('o.created_at >= :from', { from })
      .andWhere('o.created_at < :to', { to })
      .getRawOne<{ revenue: string; orderCount: string }>();

    return {
      revenue: Number(row?.revenue ?? 0).toFixed(2),
      orderCount: Number(row?.orderCount ?? 0),
    };
  }

  /**
   * Count orders grouped by status since a given date.
   */
  async countOrdersByStatus(
    shopId: string,
    since: Date,
  ): Promise<OrderStatusCount[]> {
    const rows = await this.orders
      .createQueryBuilder('o')
      .select('o.status', 'status')
      .addSelect('COUNT(*)::int', 'count')
      .where('o.shop_id = :shopId', { shopId })
      .andWhere('o.created_at >= :since', { since })
      .groupBy('o.status')
      .getRawMany<{ status: OrderStatus; count: string }>();

    return rows.map((r) => ({ status: r.status, count: Number(r.count) }));
  }

  /**
   * Total orders count for the shop since a given date.
   */
  async countTotalOrders(shopId: string, since: Date): Promise<number> {
    return this.orders
      .createQueryBuilder('o')
      .where('o.shop_id = :shopId', { shopId })
      .andWhere('o.created_at >= :since', { since })
      .getCount();
  }

  /**
   * Find variants with available_stock below threshold.
   */
  async findLowStockVariants(
    shopId: string,
    threshold: number,
    limit = 20,
  ): Promise<{ items: LowStockItem[]; total: number }> {
    const qb = this.variants
      .createQueryBuilder('v')
      .innerJoin(Product, 'p', 'p.id = v.product_id')
      .select('v.id', 'variantId')
      .addSelect('v.sku', 'sku')
      .addSelect('p.title', 'productTitle')
      .addSelect('v.available_stock', 'availableStock')
      .addSelect('v.reserved_stock', 'reservedStock')
      .addSelect('v.selling_price', 'sellingPrice')
      .where('v.shop_id = :shopId', { shopId })
      .andWhere('v.available_stock < :threshold', { threshold })
      .orderBy('v.available_stock', 'ASC');

    const total = await qb.getCount();
    const items = await qb
      .limit(limit)
      .getRawMany<{
        variantId: string;
        sku: string;
        productTitle: string;
        availableStock: string;
        reservedStock: string;
        sellingPrice: string;
      }>();

    return {
      items: items.map((i) => ({
        variantId: i.variantId,
        sku: i.sku,
        productTitle: i.productTitle,
        availableStock: Number(i.availableStock),
        reservedStock: Number(i.reservedStock),
        sellingPrice: i.sellingPrice,
      })),
      total,
    };
  }

  /**
   * Count RMA requests for the shop since a given date.
   */
  async countRma(shopId: string, since: Date): Promise<number> {
    return this.rma
      .createQueryBuilder('r')
      .where('r.shop_id = :shopId', { shopId })
      .andWhere('r.created_at >= :since', { since })
      .getCount();
  }

  /**
   * Revenue time series grouped by day, week, or month.
   */
  async revenueTimeSeries(
    shopId: string,
    from: Date,
    to: Date,
    groupBy: RevenueGroupBy,
  ): Promise<RevenueTimePoint[]> {
    const truncExpr = this.getTruncExpr(groupBy);

    const rows = await this.orders
      .createQueryBuilder('o')
      .select(`${truncExpr}`, 'date')
      .addSelect('COALESCE(SUM(o.subtotal::numeric), 0)', 'revenue')
      .addSelect('COUNT(*)::int', 'orderCount')
      .where('o.shop_id = :shopId', { shopId })
      .andWhere('o.status = :status', { status: OrderStatus.DELIVERED })
      .andWhere('o.created_at >= :from', { from })
      .andWhere('o.created_at < :to', { to })
      .groupBy('date')
      .orderBy('date', 'ASC')
      .getRawMany<{ date: string; revenue: string; orderCount: string }>();

    return rows.map((r) => ({
      date: new Date(r.date).toISOString(),
      revenue: Number(r.revenue).toFixed(2),
      orderCount: Number(r.orderCount),
    }));
  }

  /**
   * Top selling products by quantity sold (delivered orders only).
   */
  async topSellingProducts(
    shopId: string,
    from: Date,
    to: Date,
    limit = 10,
  ): Promise<TopProductItem[]> {
    const rows = await this.orderItems
      .createQueryBuilder('oi')
      .innerJoin(Order, 'o', 'o.id = oi.order_id')
      .innerJoin(Product, 'p', 'p.id = oi.product_id')
      .select('oi.product_id', 'productId')
      .addSelect('p.title', 'title')
      .addSelect('SUM(oi.quantity)::int', 'totalQuantity')
      .addSelect('COALESCE(SUM(oi.line_total::numeric), 0)', 'totalRevenue')
      .addSelect('p.images', 'images')
      .where('o.shop_id = :shopId', { shopId })
      .andWhere('o.status = :status', { status: OrderStatus.DELIVERED })
      .andWhere('o.created_at >= :from', { from })
      .andWhere('o.created_at < :to', { to })
      .groupBy('oi.product_id')
      .addGroupBy('p.title')
      .addGroupBy('p.images')
      .orderBy('"totalQuantity"', 'DESC')
      .limit(limit)
      .getRawMany<{
        productId: string;
        title: string;
        totalQuantity: string;
        totalRevenue: string;
        images: string | null;
      }>();

    return rows.map((r) => ({
      productId: r.productId,
      title: r.title,
      totalQuantity: Number(r.totalQuantity),
      totalRevenue: Number(r.totalRevenue).toFixed(2),
      thumbnailUrl: extractFirstImage(r.images),
    }));
  }

  /**
   * RMA rate: total RMA requests vs total delivered orders in a period.
   */
  async rmaRate(
    shopId: string,
    from: Date,
    to: Date,
  ): Promise<RmaRateResult> {
    const [totalRma, totalDelivered] = await Promise.all([
      this.rma
        .createQueryBuilder('r')
        .where('r.shop_id = :shopId', { shopId })
        .andWhere('r.created_at >= :from', { from })
        .andWhere('r.created_at < :to', { to })
        .getCount(),
      this.orders
        .createQueryBuilder('o')
        .where('o.shop_id = :shopId', { shopId })
        .andWhere('o.status = :status', { status: OrderStatus.DELIVERED })
        .andWhere('o.created_at >= :from', { from })
        .andWhere('o.created_at < :to', { to })
        .getCount(),
    ]);

    const rmaRatePercent =
      totalDelivered > 0
        ? Number(((totalRma / totalDelivered) * 100).toFixed(2))
        : null;

    return { totalRma, totalDelivered, rmaRatePercent };
  }

  private getTruncExpr(groupBy: RevenueGroupBy): string {
    switch (groupBy) {
      case 'day':
        return "date_trunc('day', o.created_at)";
      case 'week':
        return "date_trunc('week', o.created_at)";
      case 'month':
        return "date_trunc('month', o.created_at)";
    }
  }
}

/**
 * Extract the first URL from a simple-json images column.
 * TypeORM simple-json stores arrays as JSON text in a TEXT column.
 */
function extractFirstImage(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed[0];
    }
    return null;
  } catch {
    return null;
  }
}
