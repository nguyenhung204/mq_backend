import { ForbiddenException, Injectable } from '@nestjs/common';
import { Permission, PermissionScope } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import { RbacService } from '../../common/rbac/rbac.service';
import {
  AdminChartRange,
  TopShopsRange,
} from './dto/admin-chart-query.dto';
import {
  AdminDashboardRepository,
  startOfUtcDay,
  startOfUtcWeek,
} from './admin-dashboard.repository';
import { AdminDashboardSection } from './dto/admin-dashboard-query.dto';

export type DashboardCountTile = {
  count: number;
  href?: string;
  amount?: string;
};

export type AdminDashboardQueues = {
  shopsPending?: DashboardCountTile;
  productsPending?: DashboardCountTile;
  ordersPending?: DashboardCountTile;
  rmaPending?: DashboardCountTile;
  settlementsPendingReconcile?: DashboardCountTile;
  sellerPayoutsPending?: DashboardCountTile;
  walletPayoutsPending?: DashboardCountTile;
  promotionsPending?: DashboardCountTile;
  dsarSubmitted?: DashboardCountTile;
  dsarApprovedAwaitingExecute?: DashboardCountTile;
  staffPending?: DashboardCountTile;
  financeConfigsPending?: DashboardCountTile;
};

export type AdminDashboardSnapshot = {
  ordersToday: number;
  ordersThisWeek: number;
  gmvIncurredThisMonth: string;
  gmvPlatformTotal: string;
  gmvDeliveredThisMonth: string;
  activeShops: number;
  activeProducts: number;
  suspendedShops: number;
};

@Injectable()
export class AdminDashboardService {
  constructor(
    private readonly repo: AdminDashboardRepository,
    private readonly rbac: RbacService,
  ) {}

  async build(
    roles: UserRole[],
    sections: Set<AdminDashboardSection>,
  ): Promise<{
    message: string;
    data: {
      queues?: AdminDashboardQueues;
      snapshot?: Partial<AdminDashboardSnapshot>;
      generatedAt: string;
    };
  }> {
    const [queues, snapshot] = await Promise.all([
      sections.has('queues') ? this.buildQueues(roles) : Promise.resolve(undefined),
      sections.has('snapshot')
        ? this.buildSnapshot(roles)
        : Promise.resolve(undefined),
    ]);

    return {
      message: 'Admin dashboard retrieved successfully',
      data: {
        ...(queues !== undefined ? { queues } : {}),
        ...(snapshot !== undefined ? { snapshot } : {}),
        generatedAt: new Date().toISOString(),
      },
    };
  }

  private async buildQueues(
    roles: UserRole[],
  ): Promise<AdminDashboardQueues> {
    type Task = {
      key: keyof AdminDashboardQueues;
      run: () => Promise<DashboardCountTile>;
    };

    const tasks: Task[] = [];

    if (this.hasAnyScope(roles, Permission.APPROVE_SELLER)) {
      tasks.push({
        key: 'shopsPending',
        run: async () => ({
          count: await this.repo.countShopsPending(),
          href: '/admin/shops?status=PENDING',
        }),
      });
    }

    if (this.hasAnyScope(roles, Permission.APPROVE_PRODUCT)) {
      tasks.push({
        key: 'productsPending',
        run: async () => ({
          count: await this.repo.countProductsPending(),
          href: '/admin/products?status=PENDING',
        }),
      });
    }

    if (this.hasAllScope(roles, Permission.VIEW_ORDER)) {
      tasks.push({
        key: 'ordersPending',
        run: async () => ({
          count: await this.repo.countOrdersInbox(),
          href: '/admin/orders',
        }),
      });
    }

    if (this.hasAnyScope(roles, Permission.PROCESS_RMA)) {
      tasks.push({
        key: 'rmaPending',
        run: async () => ({
          count: await this.repo.countRmaPending(),
          href: '/admin/rma?status=REQUESTED',
        }),
      });
    }

    if (this.hasAllScope(roles, Permission.VIEW_TRANSACT)) {
      tasks.push({
        key: 'settlementsPendingReconcile',
        run: async () => {
          const { count, amount } =
            await this.repo.countSettlementsPendingReconcile();
          return {
            count,
            amount,
            href: '/admin/settlements?status=PENDING_RECONCILE',
          };
        },
      });
    }

    if (this.hasAnyScope(roles, Permission.PAYOUT_SELLER)) {
      tasks.push({
        key: 'sellerPayoutsPending',
        run: async () => ({
          count: await this.repo.countSellerPayoutsPending(),
          href: '/admin/seller-payouts?status=PENDING',
        }),
      });
    }

    if (this.hasAnyScope(roles, Permission.APPROVE_PAYOUT)) {
      tasks.push({
        key: 'walletPayoutsPending',
        run: async () => {
          const { count, amount } =
            await this.repo.countWalletPayoutsPending();
          return {
            count,
            amount,
            href: '/admin/wallet/payouts?status=PENDING',
          };
        },
      });
    }

    if (this.hasAnyScope(roles, Permission.APPROVE_PROMO)) {
      tasks.push({
        key: 'promotionsPending',
        run: async () => ({
          count: await this.repo.countPromotionsPending(),
          href: '/admin/promotions?status=PENDING',
        }),
      });
    }

    if (this.hasAnyScope(roles, Permission.PROCESS_DSAR)) {
      tasks.push(
        {
          key: 'dsarSubmitted',
          run: async () => ({
            count: await this.repo.countDsarSubmitted(),
            href: '/admin/dsar?status=SUBMITTED',
          }),
        },
        {
          key: 'dsarApprovedAwaitingExecute',
          run: async () => ({
            count: await this.repo.countDsarApprovedAwaitingExecute(),
            href: '/admin/dsar?status=APPROVED',
          }),
        },
      );
    }

    if (
      this.hasAnyScope(roles, Permission.MANAGE_STAFF) ||
      this.hasAnyScope(roles, Permission.ASSIGN_ROLES)
    ) {
      tasks.push({
        key: 'staffPending',
        run: async () => ({
          count: await this.repo.countStaffPending(),
          href: '/admin/staff?status=PENDING',
        }),
      });
    }

    if (this.hasAnyScope(roles, Permission.CONFIG_FEE)) {
      tasks.push({
        key: 'financeConfigsPending',
        run: async () => ({
          count: await this.repo.countFinanceConfigsPending(),
          href: '/admin/finance/config?status=PENDING_APPROVAL',
        }),
      });
    }

    const results = await Promise.all(tasks.map((t) => t.run()));
    const queues: AdminDashboardQueues = {};
    tasks.forEach((task, i) => {
      queues[task.key] = results[i];
    });
    return queues;
  }

  private async buildSnapshot(
    roles: UserRole[],
  ): Promise<Partial<AdminDashboardSnapshot>> {
    type Task = {
      key: keyof AdminDashboardSnapshot;
      run: () => Promise<number | string>;
    };

    const tasks: Task[] = [];

    if (this.hasAllScope(roles, Permission.VIEW_ORDER)) {
      tasks.push(
        {
          key: 'ordersToday',
          run: () => this.repo.countOrdersSince(startOfUtcDay()),
        },
        {
          key: 'ordersThisWeek',
          run: () => this.repo.countOrdersSince(startOfUtcWeek()),
        },
      );
    }

    if (
      this.hasAllScope(roles, Permission.VIEW_TRANSACT) ||
      this.hasAnyScope(roles, Permission.CONFIG_MLM)
    ) {
      tasks.push(
        {
          key: 'gmvIncurredThisMonth',
          run: () => this.repo.sumGmvIncurredThisMonth(),
        },
        {
          key: 'gmvPlatformTotal',
          run: () => this.repo.sumGmvPlatformTotal(),
        },
        {
          key: 'gmvDeliveredThisMonth',
          run: () => this.repo.sumGmvDeliveredThisMonthUtc(),
        },
      );
    }

    if (
      this.hasAnyScope(roles, Permission.APPROVE_SELLER) ||
      this.hasAnyScope(roles, Permission.SUSPEND_SHOP)
    ) {
      tasks.push(
        {
          key: 'activeShops',
          run: () => this.repo.countActiveShops(),
        },
        {
          key: 'suspendedShops',
          run: () => this.repo.countSuspendedShops(),
        },
      );
    }

    if (this.hasAnyScope(roles, Permission.APPROVE_PRODUCT)) {
      tasks.push({
        key: 'activeProducts',
        run: () => this.repo.countActiveProducts(),
      });
    }

    const results = await Promise.all(tasks.map((t) => t.run()));
    const snapshot: Partial<AdminDashboardSnapshot> = {};
    tasks.forEach((task, i) => {
      (snapshot as Record<string, number | string>)[task.key] = results[i];
    });
    return snapshot;
  }

  /**
   * Platform-wide (ALL/APPROVE) grant. SELF/SHOP grants (BUYER RMA, SELLER
   * payouts) must not unlock platform-wide queue counts.
   */
  private hasAnyScope(roles: UserRole[], permission: Permission): boolean {
    const scope = this.rbac.getScope(roles, permission);
    return scope === PermissionScope.ALL || scope === PermissionScope.APPROVE;
  }

  private hasAllScope(roles: UserRole[], permission: Permission): boolean {
    return this.rbac.getScope(roles, permission) === PermissionScope.ALL;
  }

  // ─── Chart endpoints ──────────────────────────────────────────────

  async getGmvChart(roles: UserRole[], range: AdminChartRange = '30d') {
    this.assertAllScope(roles, Permission.VIEW_ORDER);
    const { from, to, groupBy } = resolveAdminChartRange(range);
    const current = await this.repo.gmvTimeSeries(from, to, groupBy);
    return {
      message: 'GMV chart retrieved successfully',
      data: { range, groupBy, current, generatedAt: new Date().toISOString() },
    };
  }

  async getOrdersChart(roles: UserRole[], range: AdminChartRange = '30d') {
    this.assertAllScope(roles, Permission.VIEW_ORDER);
    const { from, to, groupBy } = resolveAdminChartRange(range);
    const current = await this.repo.ordersTimeSeries(from, to, groupBy);
    return {
      message: 'Orders chart retrieved successfully',
      data: { range, groupBy, current, generatedAt: new Date().toISOString() },
    };
  }

  async getOrderStatusDistribution(roles: UserRole[], range: AdminChartRange = '30d') {
    this.assertAllScope(roles, Permission.VIEW_ORDER);
    const { from, to } = resolveAdminChartRange(range);
    const distribution = await this.repo.orderStatusDistribution(from, to);
    return {
      message: 'Order status distribution retrieved successfully',
      data: { range, distribution, generatedAt: new Date().toISOString() },
    };
  }

  async getTopShops(
    roles: UserRole[],
    options: { range?: TopShopsRange; limit?: number },
  ) {
    this.assertAllScope(roles, Permission.VIEW_ORDER);
    const range = options.range ?? '30d';
    const limit = options.limit ?? 10;
    const days = range === '7d' ? 7 : range === '30d' ? 30 : 90;
    const now = new Date();
    const from = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    const items = await this.repo.topShopsByRevenue(from, now, limit);
    return {
      message: 'Top shops retrieved successfully',
      data: { range, items, generatedAt: new Date().toISOString() },
    };
  }

  async getNewUsersChart(roles: UserRole[], range: AdminChartRange = '30d') {
    this.assertAnyScope(roles, Permission.VIEW_USERS);
    const { from, to, groupBy } = resolveAdminChartRange(range);
    const current = await this.repo.newUsersTimeSeries(from, to, groupBy);
    return {
      message: 'New users chart retrieved successfully',
      data: { range, groupBy, current, generatedAt: new Date().toISOString() },
    };
  }

  private assertAllScope(roles: UserRole[], permission: Permission): void {
    if (!this.hasAllScope(roles, permission)) {
      throw new ForbiddenException(`Missing permission: ${permission}`);
    }
  }

  private assertAnyScope(roles: UserRole[], permission: Permission): void {
    if (!this.hasAnyScope(roles, permission)) {
      throw new ForbiddenException(`Missing permission: ${permission}`);
    }
  }
}

function resolveAdminChartRange(range: AdminChartRange): {
  from: Date;
  to: Date;
  groupBy: 'day' | 'month';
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
