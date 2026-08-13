import { ForbiddenException, Injectable } from '@nestjs/common';
import { OrderStatus } from '../../common/constants/order-status';
import { Permission } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import { RbacService } from '../../common/rbac/rbac.service';
import {
  monthRangeSettlement,
  previousYearMonthSettlement,
  wallClockSettlement,
} from '../commission/settlement-time';
import { ShopsService } from '../shops/shops.service';
import { ChartRange } from './dto/revenue-chart-query.dto';
import { TopProductsRange } from './dto/top-products-query.dto';
import { SellerDashboardSection } from './dto/seller-dashboard-query.dto';
import {
  LowStockItem,
  RevenueGroupBy,
  RevenueTimePoint,
  RmaRateResult,
  SellerDashboardRepository,
  TopProductItem,
} from './seller-dashboard.repository';

const DEFAULT_LOW_STOCK_THRESHOLD = 10;

export interface DashboardSummary {
  revenueIncurredThisMonth: string;
  revenueThisMonth: string;
  revenueLastMonth: string;
  revenueGrowthPercent: number | null;
  totalOrders: number;
  deliveredOrders: number;
  cancelledOrders: number;
  pendingOrders: number;
  processingOrders: number;
  rmaRate: RmaRateResult;
}

export interface DashboardLowStock {
  threshold: number;
  items: LowStockItem[];
  total: number;
}

@Injectable()
export class SellerDashboardService {
  constructor(
    private readonly repo: SellerDashboardRepository,
    private readonly rbac: RbacService,
    private readonly shopsService: ShopsService,
  ) {}

  async build(
    actorId: string,
    actorRoles: UserRole[],
    sections: Set<SellerDashboardSection>,
    options: { lowStockThreshold?: number },
  ) {
    const wantSummary = sections.has('summary');
    const wantLowStock = sections.has('lowStock');
    const canSummary = this.rbac.can(actorRoles, Permission.VIEW_ORDER);
    const canLowStock = this.rbac.can(actorRoles, Permission.WARN_INVENTORY);

    if (!((wantSummary && canSummary) || (wantLowStock && canLowStock))) {
      throw new ForbiddenException(
        `Missing permission: ${
          wantSummary ? Permission.VIEW_ORDER : Permission.WARN_INVENTORY
        }`,
      );
    }

    const shop =
      await this.shopsService.resolveShopForInventoryActor(actorId);

    const [summary, lowStock] = await Promise.all([
      wantSummary && canSummary
        ? this.buildSummary(shop.id)
        : Promise.resolve(undefined),
      wantLowStock && canLowStock
        ? this.buildLowStock(
            shop.id,
            options.lowStockThreshold ?? DEFAULT_LOW_STOCK_THRESHOLD,
          )
        : Promise.resolve(undefined),
    ]);

    return {
      message: 'Seller dashboard retrieved successfully',
      data: {
        ...(summary !== undefined ? { summary } : {}),
        ...(lowStock !== undefined ? { lowStock } : {}),
        generatedAt: new Date().toISOString(),
      },
    };
  }

  private async buildSummary(shopId: string): Promise<DashboardSummary> {
    const now = new Date();
    const { y, m } = wallClockSettlement(now);
    const thisMonth = monthRangeSettlement(
      `${y}-${String(m).padStart(2, '0')}`,
    );
    const lastMonth = monthRangeSettlement(previousYearMonthSettlement(now));

    const [
      revenueIncurredThisMonth,
      revenueThisMonth,
      revenueLastMonth,
      statusCounts,
      rmaRate,
    ] = await Promise.all([
      this.repo.incurredRevenueInRange(shopId, thisMonth.start, now),
      this.repo.eligibleRevenueInRange(shopId, thisMonth.start, now),
      this.repo.eligibleRevenueInRange(
        shopId,
        lastMonth.start,
        thisMonth.start,
      ),
      this.repo.countOrdersByStatus(shopId, thisMonth.start),
      this.repo.rmaRate(shopId, thisMonth.start, now),
    ]);

    const statusMap = new Map(statusCounts.map((s) => [s.status, s.count]));

    const delivered = statusMap.get(OrderStatus.DELIVERED) ?? 0;
    const cancelled = statusMap.get(OrderStatus.CANCELLED) ?? 0;
    const refunded =
      (statusMap.get(OrderStatus.REFUND_APPROVED) ?? 0) +
      (statusMap.get(OrderStatus.REFUNDED) ?? 0);
    const pending = statusMap.get(OrderStatus.PENDING) ?? 0;
    const processing =
      (statusMap.get(OrderStatus.PAID) ?? 0) +
      (statusMap.get(OrderStatus.CONFIRMED) ?? 0) +
      (statusMap.get(OrderStatus.PACKED) ?? 0) +
      (statusMap.get(OrderStatus.SHIPPED) ?? 0);

    const totalOrders =
      delivered + cancelled + refunded + pending + processing;

    const lastRev = Number(revenueLastMonth.revenue);
    const thisRev = Number(revenueThisMonth.revenue);
    const growthPercent =
      lastRev > 0
        ? Number((((thisRev - lastRev) / lastRev) * 100).toFixed(2))
        : null;

    return {
      revenueIncurredThisMonth: revenueIncurredThisMonth.revenue,
      revenueThisMonth: revenueThisMonth.revenue,
      revenueLastMonth: revenueLastMonth.revenue,
      revenueGrowthPercent: growthPercent,
      totalOrders,
      deliveredOrders: delivered,
      cancelledOrders: cancelled + refunded,
      pendingOrders: pending,
      processingOrders: processing,
      rmaRate,
    };
  }

  /**
   * Revenue chart — time series grouped by day or month.
   */
  async getRevenueChart(
    actorId: string,
    actorRoles: UserRole[],
    options: { range?: ChartRange; comparePrevious?: boolean },
  ) {
    this.assertCan(actorRoles, Permission.VIEW_ORDER);
    const shop =
      await this.shopsService.resolveShopForInventoryActor(actorId);

    const range = options.range ?? '30d';
    const { from, to, groupBy } = resolveChartRange(range);

    const current = await this.repo.revenueTimeSeries(
      shop.id,
      from,
      to,
      groupBy,
    );

    let previous: RevenueTimePoint[] | undefined;
    if (options.comparePrevious) {
      const duration = to.getTime() - from.getTime();
      const prevFrom = new Date(from.getTime() - duration);
      const prevTo = from;
      previous = await this.repo.revenueTimeSeries(
        shop.id,
        prevFrom,
        prevTo,
        groupBy,
      );
    }

    return {
      message: 'Revenue chart retrieved successfully',
      data: {
        range,
        groupBy,
        current,
        ...(previous !== undefined ? { previous } : {}),
        generatedAt: new Date().toISOString(),
      },
    };
  }

  /**
   * Top selling products by quantity.
   */
  async getTopProducts(
    actorId: string,
    actorRoles: UserRole[],
    options: { range?: TopProductsRange; limit?: number },
  ) {
    this.assertCan(actorRoles, Permission.VIEW_ORDER);
    const shop =
      await this.shopsService.resolveShopForInventoryActor(actorId);

    const range = options.range ?? '30d';
    const limit = options.limit ?? 10;
    const { from, to } = resolveProductsRange(range);

    const items: TopProductItem[] = await this.repo.topSellingProducts(
      shop.id,
      from,
      to,
      limit,
    );

    return {
      message: 'Top products retrieved successfully',
      data: {
        range,
        items,
        generatedAt: new Date().toISOString(),
      },
    };
  }

  private async buildLowStock(
    shopId: string,
    threshold: number,
  ): Promise<DashboardLowStock> {
    const result = await this.repo.findLowStockVariants(shopId, threshold);
    return {
      threshold,
      items: result.items,
      total: result.total,
    };
  }

  private assertCan(roles: UserRole[], permission: Permission): void {
    if (!this.rbac.can(roles, permission)) {
      throw new ForbiddenException(`Missing permission: ${permission}`);
    }
  }
}

function resolveChartRange(range: ChartRange): {
  from: Date;
  to: Date;
  groupBy: RevenueGroupBy;
} {
  const now = new Date();
  switch (range) {
    case '7d':
      return {
        from: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000),
        to: now,
        groupBy: 'day',
      };
    case '30d':
      return {
        from: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000),
        to: now,
        groupBy: 'day',
      };
    case '12m':
      return {
        from: new Date(
          Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth(), 1),
        ),
        to: now,
        groupBy: 'month',
      };
  }
}

function resolveProductsRange(range: TopProductsRange): {
  from: Date;
  to: Date;
} {
  const now = new Date();
  const days = range === '7d' ? 7 : range === '30d' ? 30 : 90;
  return {
    from: new Date(now.getTime() - days * 24 * 60 * 60 * 1000),
    to: now,
  };
}
