import { ForbiddenException, Injectable } from '@nestjs/common';
import { OrderStatus } from '../../common/constants/order-status';
import { Permission } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import { RbacService } from '../../common/rbac/rbac.service';
import { ShopsService } from '../shops/shops.service';
import { SellerDashboardSection } from './dto/seller-dashboard-query.dto';
import {
  LowStockItem,
  SellerDashboardRepository,
} from './seller-dashboard.repository';

const DEFAULT_LOW_STOCK_THRESHOLD = 10;

export interface DashboardSummary {
  revenueThisMonth: string;
  revenueLastMonth: string;
  revenueGrowthPercent: number | null;
  totalOrders: number;
  deliveredOrders: number;
  cancelledOrders: number;
  pendingOrders: number;
  processingOrders: number;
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
    this.assertCan(actorRoles, Permission.VIEW_ORDER);

    const shop =
      await this.shopsService.resolveShopForInventoryActor(actorId);

    const [summary, lowStock] = await Promise.all([
      sections.has('summary')
        ? this.buildSummary(shop.id)
        : Promise.resolve(undefined),
      sections.has('lowStock')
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
    const thisMonthStart = startOfUtcMonth(now);
    const lastMonthStart = startOfUtcMonth(
      new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)),
    );

    const [revenueThisMonth, revenueLastMonth, statusCounts] =
      await Promise.all([
        this.repo.revenueInRange(shopId, thisMonthStart, now),
        this.repo.revenueInRange(shopId, lastMonthStart, thisMonthStart),
        this.repo.countOrdersByStatus(shopId, thisMonthStart),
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
      revenueThisMonth: revenueThisMonth.revenue,
      revenueLastMonth: revenueLastMonth.revenue,
      revenueGrowthPercent: growthPercent,
      totalOrders,
      deliveredOrders: delivered,
      cancelledOrders: cancelled + refunded,
      pendingOrders: pending,
      processingOrders: processing,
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

function startOfUtcMonth(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1, 0, 0, 0, 0),
  );
}
