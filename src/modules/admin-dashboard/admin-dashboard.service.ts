import { ForbiddenException, Injectable } from '@nestjs/common';
import { Permission, PermissionScope } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import { RbacService } from '../../common/rbac/rbac.service';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { UsersService } from '../users/users.service';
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

/** The caller of a dashboard read: id + roles (an AuthUser fits). */
export type DashboardActor = Pick<AuthUser, 'id' | 'roles'>;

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
    private readonly usersService: UsersService,
  ) {}

  /**
   * N1: the shop a staff account bound to a shop (users.shop_id) is confined to. The order / RMA / settlement / payout / GMV numbers of
   * the dashboard are then that shop's only; undefined = platform staff and ADMIN / SUPER_ADMIN: the whole marketplace, as before.
   * Other tiles are unchanged: wallet payouts, DSAR, staff, fee configs, users have no shop; shops / products / promotions pending and the
   * active-shop / product counts are shop-owned but only ADMIN / SUPER_ADMIN reach them (matrix: WAREHOUSE, CS, ACCOUNTANT have no grant).
   */
  private async boundShop(actor: DashboardActor): Promise<string | undefined> {
    return (await this.usersService.resolveStaffBoundShopId(actor.id, actor.roles)) ?? undefined;
  }

  async build(
    actor: DashboardActor,
    sections: Set<AdminDashboardSection>,
  ): Promise<{
    message: string;
    data: {
      queues?: AdminDashboardQueues;
      snapshot?: Partial<AdminDashboardSnapshot>;
      generatedAt: string;
    };
  }> {
    const roles = actor.roles;
    const shopId = await this.boundShop(actor);
    const [queues, snapshot] = await Promise.all([
      sections.has('queues') ? this.buildQueues(roles, shopId) : Promise.resolve(undefined),
      sections.has('snapshot')
        ? this.buildSnapshot(roles, shopId)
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
    shopId?: string,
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

    // UI-15: a work queue, so only for roles that can act on an order (ACCOUNTANT reads orders but has no page for them)
    if (
      this.hasAllScope(roles, Permission.VIEW_ORDER) &&
      this.hasAnyScope(roles, Permission.UPDATE_ORDER)
    ) {
      tasks.push({
        key: 'ordersPending',
        run: async () => ({
          count: await this.repo.countOrdersInbox(shopId),
          href: '/admin/orders',
        }),
      });
    }

    if (this.hasAnyScope(roles, Permission.PROCESS_RMA)) {
      tasks.push({
        key: 'rmaPending',
        run: async () => ({
          count: await this.repo.countRmaPending(shopId),
          href: '/admin/rma?status=REQUESTED',
        }),
      });
    }

    if (this.hasAllScope(roles, Permission.VIEW_TRANSACT)) {
      tasks.push({
        key: 'settlementsPendingReconcile',
        run: async () => {
          const { count, amount } =
            await this.repo.countSettlementsPendingReconcile(shopId);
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
          count: await this.repo.countSellerPayoutsPending(shopId),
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
    shopId?: string,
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
          run: () => this.repo.countOrdersSince(startOfUtcDay(), shopId),
        },
        {
          key: 'ordersThisWeek',
          run: () => this.repo.countOrdersSince(startOfUtcWeek(), shopId),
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
          run: () => this.repo.sumGmvIncurredThisMonth(shopId),
        },
        {
          key: 'gmvPlatformTotal',
          run: () => this.repo.sumGmvPlatformTotal(shopId),
        },
        {
          key: 'gmvDeliveredThisMonth',
          run: () => this.repo.sumGmvDeliveredThisMonthUtc(shopId),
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

  async getGmvChart(actor: DashboardActor, range: AdminChartRange = '30d') {
    this.assertAllScope(actor.roles, Permission.VIEW_ORDER);
    const { from, to, groupBy } = resolveAdminChartRange(range);
    const current = await this.repo.gmvTimeSeries(from, to, groupBy, await this.boundShop(actor));
    return {
      message: 'GMV chart retrieved successfully',
      data: { range, groupBy, current, generatedAt: new Date().toISOString() },
    };
  }

  async getOrdersChart(actor: DashboardActor, range: AdminChartRange = '30d') {
    this.assertAllScope(actor.roles, Permission.VIEW_ORDER);
    const { from, to, groupBy } = resolveAdminChartRange(range);
    const current = await this.repo.ordersTimeSeries(from, to, groupBy, await this.boundShop(actor));
    return {
      message: 'Orders chart retrieved successfully',
      data: { range, groupBy, current, generatedAt: new Date().toISOString() },
    };
  }

  async getOrderStatusDistribution(actor: DashboardActor, range: AdminChartRange = '30d') {
    this.assertAllScope(actor.roles, Permission.VIEW_ORDER);
    const { from, to } = resolveAdminChartRange(range);
    const distribution = await this.repo.orderStatusDistribution(from, to, await this.boundShop(actor));
    return {
      message: 'Order status distribution retrieved successfully',
      data: { range, distribution, generatedAt: new Date().toISOString() },
    };
  }

  async getTopShops(
    actor: DashboardActor,
    options: { range?: TopShopsRange; limit?: number },
  ) {
    this.assertAllScope(actor.roles, Permission.VIEW_ORDER);
    const range = options.range ?? '30d';
    const limit = options.limit ?? 10;
    const days = range === '7d' ? 7 : range === '30d' ? 30 : 90;
    const now = new Date();
    const from = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    const items = await this.repo.topShopsByRevenue(from, now, limit, await this.boundShop(actor));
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
