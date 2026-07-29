import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { OrderStatus } from '../../common/constants/order-status';
import { Order } from '../orders/entities/order.entity';
import { OrderItem } from '../orders/entities/order-item.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { Variant } from '../inventory/entities/variant.entity';
import { Product } from '../products/entities/product.entity';

export interface RevenueResult {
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
}
