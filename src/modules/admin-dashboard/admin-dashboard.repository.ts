import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { FinanceConfigStatus } from '../../common/constants/finance-config-status';
import { OrderStatus } from '../../common/constants/order-status';
import { PayoutStatus } from '../../common/constants/payout-status';
import { ProductStatus } from '../../common/constants/product-status';
import { PromotionStatus } from '../../common/constants/promotion-status';
import { RmaStatus } from '../../common/constants/rma-status';
import { SettlementStatus } from '../../common/constants/settlement-status';
import { ShopStatus } from '../../common/constants/shop-status';
import { UserStatus } from '../../common/constants/user-status';
import { PayoutRequestStatus } from '../../common/constants/wallet.constants';
import { FinanceConfig } from '../finance/entities/finance-config.entity';
import { SellerPayout } from '../finance/entities/seller-payout.entity';
import { Promotion } from '../marketing/entities/promotion.entity';
import {
  monthRangeSettlement,
  wallClockSettlement,
} from '../commission/settlement-time';
import { Order } from '../orders/entities/order.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { SellerSettlement } from '../orders/entities/seller-settlement.entity';
import { Product } from '../products/entities/product.entity';
import { Shop } from '../shops/entities/shop.entity';
import {
  DsarRequest,
  DsarRequestStatus,
} from '../users/entities/dsar-request.entity';
import { User } from '../users/entities/user.entity';
import { PayoutRequest } from '../wallet/entities/payout-request.entity';

const ORDER_INBOX_STATUSES = [
  OrderStatus.PAID,
  OrderStatus.CONFIRMED,
  OrderStatus.PACKED,
  OrderStatus.SHIPPED,
] as const;

@Injectable()
export class AdminDashboardRepository {
  constructor(
    @InjectRepository(Shop)
    private readonly shops: Repository<Shop>,
    @InjectRepository(Product)
    private readonly products: Repository<Product>,
    @InjectRepository(Order)
    private readonly orders: Repository<Order>,
    @InjectRepository(RmaRequest)
    private readonly rma: Repository<RmaRequest>,
    @InjectRepository(SellerSettlement)
    private readonly settlements: Repository<SellerSettlement>,
    @InjectRepository(SellerPayout)
    private readonly sellerPayouts: Repository<SellerPayout>,
    @InjectRepository(PayoutRequest)
    private readonly walletPayouts: Repository<PayoutRequest>,
    @InjectRepository(Promotion)
    private readonly promotions: Repository<Promotion>,
    @InjectRepository(DsarRequest)
    private readonly dsar: Repository<DsarRequest>,
    @InjectRepository(User)
    private readonly users: Repository<User>,
    @InjectRepository(FinanceConfig)
    private readonly financeConfigs: Repository<FinanceConfig>,
  ) {}

  countShopsPending(): Promise<number> {
    return this.shops.count({ where: { status: ShopStatus.PENDING } });
  }

  countProductsPending(): Promise<number> {
    return this.products.count({ where: { status: ProductStatus.PENDING } });
  }

  // N1: every method below that reads orders / RMA / settlements / seller payouts takes an optional `shopId`: a staff account bound to a
  // shop passes its shop and gets that shop's numbers only; undefined (platform staff, ADMIN) keeps the platform-wide query.

  countOrdersInbox(shopId?: string): Promise<number> {
    const qb = this.orders
      .createQueryBuilder('o')
      .where('o.status IN (:...statuses)', {
        statuses: [...ORDER_INBOX_STATUSES],
      });
    if (shopId) qb.andWhere('o.shop_id = :shopId', { shopId });
    return qb.getCount();
  }

  countRmaPending(shopId?: string): Promise<number> {
    const shop = shopId ? { shopId } : {};
    return this.rma.count({
      where: [
        { status: RmaStatus.REQUESTED, ...shop },
        { status: RmaStatus.PENDING, ...shop },
      ],
    });
  }

  async countSettlementsPendingReconcile(shopId?: string): Promise<{
    count: number;
    amount: string;
  }> {
    const qb = this.settlements
      .createQueryBuilder('s')
      .select('COUNT(*)', 'count')
      .addSelect('COALESCE(SUM(s.amount::numeric), 0)', 'amount')
      .where('s.status = :status', {
        status: SettlementStatus.PENDING_RECONCILE,
      });
    if (shopId) qb.andWhere('s.shop_id = :shopId', { shopId });
    const row = await qb.getRawOne<{ count: string; amount: string }>();
    return {
      count: Number(row?.count ?? 0),
      amount: Number(row?.amount ?? 0).toFixed(2),
    };
  }

  countSellerPayoutsPending(shopId?: string): Promise<number> {
    return this.sellerPayouts.count({ where: { status: PayoutStatus.PENDING, ...(shopId ? { shopId } : {}) } });
  }

  async countWalletPayoutsPending(): Promise<{
    count: number;
    amount: string;
  }> {
    const row = await this.walletPayouts
      .createQueryBuilder('p')
      .select('COUNT(*)', 'count')
      .addSelect('COALESCE(SUM(p.amount::numeric), 0)', 'amount')
      .where('p.status = :status', { status: PayoutRequestStatus.PENDING })
      .getRawOne<{ count: string; amount: string }>();
    return {
      count: Number(row?.count ?? 0),
      amount: Number(row?.amount ?? 0).toFixed(2),
    };
  }

  countPromotionsPending(): Promise<number> {
    return this.promotions.count({ where: { status: PromotionStatus.PENDING } });
  }

  countDsarSubmitted(): Promise<number> {
    return this.dsar.count({ where: { status: DsarRequestStatus.SUBMITTED } });
  }

  countDsarApprovedAwaitingExecute(): Promise<number> {
    return this.dsar.count({ where: { status: DsarRequestStatus.APPROVED } });
  }

  countStaffPending(): Promise<number> {
    return this.users
      .createQueryBuilder('u')
      .where('u.status = :status', { status: UserStatus.PENDING })
      .andWhere('u.pending_roles IS NOT NULL')
      .getCount();
  }

  countFinanceConfigsPending(): Promise<number> {
    return this.financeConfigs.count({
      where: { status: FinanceConfigStatus.PENDING_APPROVAL },
    });
  }

  countOrdersSince(since: Date, shopId?: string): Promise<number> {
    const qb = this.orders
      .createQueryBuilder('o')
      .where('o.created_at >= :since', { since });
    if (shopId) qb.andWhere('o.shop_id = :shopId', { shopId });
    return qb.getCount();
  }

  /** Delivered GMV this settlement month (ops / incurred — not yet 7-day gate). */
  async sumGmvIncurredThisMonth(shopId?: string): Promise<string> {
    const { y, m } = wallClockSettlement();
    const { start, end } = monthRangeSettlement(
      `${y}-${String(m).padStart(2, '0')}`,
    );
    const qb = this.orders
      .createQueryBuilder('o')
      .select('COALESCE(SUM(o.subtotal::numeric), 0)', 'gmv')
      .where('o.delivered_at IS NOT NULL')
      .andWhere('o.delivered_at >= :start', { start })
      .andWhere('o.delivered_at < :end', { end })
      .andWhere('o.status IN (:...statuses)', {
        statuses: [
          OrderStatus.DELIVERED,
          OrderStatus.REFUND_APPROVED,
          OrderStatus.REFUNDED,
        ],
      });
    if (shopId) qb.andWhere('o.shop_id = :shopId', { shopId });
    const row = await qb.getRawOne<{ gmv: string }>();
    return Number(row?.gmv ?? 0).toFixed(2);
  }

  /** Platform GMV this settlement month — sales-eligible only. */
  async sumGmvDeliveredThisMonthUtc(shopId?: string): Promise<string> {
    const { y, m } = wallClockSettlement();
    const { start, end } = monthRangeSettlement(
      `${y}-${String(m).padStart(2, '0')}`,
    );
    return this.sumSalesEligibleGmv(start, end, shopId);
  }

  /** All-time platform GMV (sales-eligible, not refunded). */
  async sumGmvPlatformTotal(shopId?: string): Promise<string> {
    return this.sumSalesEligibleGmv(undefined, undefined, shopId);
  }

  private async sumSalesEligibleGmv(start?: Date, end?: Date, shopId?: string): Promise<string> {
    const qb = this.orders
      .createQueryBuilder('o')
      .select('COALESCE(SUM(o.subtotal::numeric), 0)', 'gmv')
      .where('o.sales_eligible_at IS NOT NULL')
      .andWhere('o.status != :refunded', { refunded: OrderStatus.REFUNDED });
    if (start) qb.andWhere('o.sales_eligible_at >= :start', { start });
    if (end) qb.andWhere('o.sales_eligible_at < :end', { end });
    if (shopId) qb.andWhere('o.shop_id = :shopId', { shopId });
    const row = await qb.getRawOne<{ gmv: string }>();
    return Number(row?.gmv ?? 0).toFixed(2);
  }

  countActiveShops(): Promise<number> {
    return this.shops.count({
      where: { status: ShopStatus.APPROVED, isSuspended: false },
    });
  }

  countSuspendedShops(): Promise<number> {
    return this.shops.count({ where: { isSuspended: true } });
  }

  countActiveProducts(): Promise<number> {
    return this.products.count({ where: { status: ProductStatus.ACTIVE } });
  }

  // ─── Chart methods ──────────────────────────────────────────────

  /**
   * GMV (sales-eligible subtotal) grouped by day/month.
   */
  async gmvTimeSeries(
    from: Date,
    to: Date,
    groupBy: 'day' | 'month',
    shopId?: string,
  ): Promise<{ date: string; gmv: string; orderCount: number }[]> {
    const trunc =
      groupBy === 'day'
        ? "date_trunc('day', o.sales_eligible_at)"
        : "date_trunc('month', o.sales_eligible_at)";

    const qb = this.orders
      .createQueryBuilder('o')
      .select(trunc, 'date')
      .addSelect('COALESCE(SUM(o.subtotal::numeric), 0)', 'gmv')
      .addSelect('COUNT(*)::int', 'orderCount')
      .where('o.sales_eligible_at IS NOT NULL')
      .andWhere('o.status != :refunded', { refunded: OrderStatus.REFUNDED })
      .andWhere('o.sales_eligible_at >= :from', { from })
      .andWhere('o.sales_eligible_at < :to', { to });
    if (shopId) qb.andWhere('o.shop_id = :shopId', { shopId });
    const rows = await qb
      .groupBy('date')
      .orderBy('date', 'ASC')
      .getRawMany<{ date: string; gmv: string; orderCount: string }>();

    return rows.map((r) => ({
      date: new Date(r.date).toISOString(),
      gmv: Number(r.gmv).toFixed(2),
      orderCount: Number(r.orderCount),
    }));
  }

  /**
   * All orders count grouped by day/month (regardless of status).
   */
  async ordersTimeSeries(
    from: Date,
    to: Date,
    groupBy: 'day' | 'month',
    shopId?: string,
  ): Promise<{ date: string; count: number }[]> {
    const trunc =
      groupBy === 'day'
        ? "date_trunc('day', o.created_at)"
        : "date_trunc('month', o.created_at)";

    const qb = this.orders
      .createQueryBuilder('o')
      .select(trunc, 'date')
      .addSelect('COUNT(*)::int', 'count')
      .where('o.created_at >= :from', { from })
      .andWhere('o.created_at < :to', { to });
    if (shopId) qb.andWhere('o.shop_id = :shopId', { shopId });
    const rows = await qb
      .groupBy('date')
      .orderBy('date', 'ASC')
      .getRawMany<{ date: string; count: string }>();

    return rows.map((r) => ({
      date: new Date(r.date).toISOString(),
      count: Number(r.count),
    }));
  }

  /**
   * Order status distribution (current month).
   */
  async orderStatusDistribution(
    from: Date,
    to: Date,
    shopId?: string,
  ): Promise<{ status: string; count: number }[]> {
    const qb = this.orders
      .createQueryBuilder('o')
      .select('o.status', 'status')
      .addSelect('COUNT(*)::int', 'count')
      .where('o.created_at >= :from', { from })
      .andWhere('o.created_at < :to', { to });
    if (shopId) qb.andWhere('o.shop_id = :shopId', { shopId });
    const rows = await qb
      .groupBy('o.status')
      .orderBy('count', 'DESC')
      .getRawMany<{ status: string; count: string }>();

    return rows.map((r) => ({ status: r.status, count: Number(r.count) }));
  }

  /**
   * Top shops by sales-eligible revenue.
   */
  async topShopsByRevenue(
    from: Date,
    to: Date,
    limit = 10,
    onlyShopId?: string,
  ): Promise<{ shopId: string; shopName: string; revenue: string; orderCount: number }[]> {
    const qb = this.orders
      .createQueryBuilder('o')
      .innerJoin(Shop, 's', 's.id = o.shop_id')
      .select('o.shop_id', 'shopId')
      .addSelect('s.name', 'shopName')
      .addSelect('COALESCE(SUM(o.subtotal::numeric), 0)', 'revenue')
      .addSelect('COUNT(*)::int', 'orderCount')
      .where('o.sales_eligible_at IS NOT NULL')
      .andWhere('o.status != :refunded', { refunded: OrderStatus.REFUNDED })
      .andWhere('o.sales_eligible_at >= :from', { from })
      .andWhere('o.sales_eligible_at < :to', { to });
    if (onlyShopId) qb.andWhere('o.shop_id = :onlyShopId', { onlyShopId });
    const rows = await qb
      .groupBy('o.shop_id')
      .addGroupBy('s.name')
      .orderBy('revenue', 'DESC')
      .limit(limit)
      .getRawMany<{
        shopId: string;
        shopName: string;
        revenue: string;
        orderCount: string;
      }>();

    return rows.map((r) => ({
      shopId: r.shopId,
      shopName: r.shopName,
      revenue: Number(r.revenue).toFixed(2),
      orderCount: Number(r.orderCount),
    }));
  }

  /**
   * New user registrations grouped by day/month.
   */
  async newUsersTimeSeries(
    from: Date,
    to: Date,
    groupBy: 'day' | 'month',
  ): Promise<{ date: string; count: number }[]> {
    const trunc =
      groupBy === 'day'
        ? "date_trunc('day', u.created_at)"
        : "date_trunc('month', u.created_at)";

    const rows = await this.users
      .createQueryBuilder('u')
      .select(trunc, 'date')
      .addSelect('COUNT(*)::int', 'count')
      .where('u.created_at >= :from', { from })
      .andWhere('u.created_at < :to', { to })
      .groupBy('date')
      .orderBy('date', 'ASC')
      .getRawMany<{ date: string; count: string }>();

    return rows.map((r) => ({
      date: new Date(r.date).toISOString(),
      count: Number(r.count),
    }));
  }
}

export function startOfUtcDay(date: Date = new Date()): Date {
  return new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate(),
      0,
      0,
      0,
      0,
    ),
  );
}

export function startOfUtcWeek(date: Date = new Date()): Date {
  const day = date.getUTCDay();
  const diff = day === 0 ? 6 : day - 1;
  const monday = new Date(date);
  monday.setUTCDate(date.getUTCDate() - diff);
  return startOfUtcDay(monday);
}
