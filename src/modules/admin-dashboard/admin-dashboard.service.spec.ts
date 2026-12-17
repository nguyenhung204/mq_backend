import { PermissionScope } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import { RbacService } from '../../common/rbac/rbac.service';
import { AdminDashboardRepository } from './admin-dashboard.repository';
import { AdminDashboardService } from './admin-dashboard.service';

describe('AdminDashboardService', () => {
  const repo = {
    countShopsPending: jest.fn(),
    countProductsPending: jest.fn(),
    countOrdersInbox: jest.fn(),
    countRmaPending: jest.fn(),
    countSettlementsPendingReconcile: jest.fn(),
    countSellerPayoutsPending: jest.fn(),
    countWalletPayoutsPending: jest.fn(),
    countPromotionsPending: jest.fn(),
    countDsarSubmitted: jest.fn(),
    countDsarApprovedAwaitingExecute: jest.fn(),
    countStaffPending: jest.fn(),
    countFinanceConfigsPending: jest.fn(),
    countOrdersSince: jest.fn(),
    sumGmvDeliveredThisMonthUtc: jest.fn(),
    sumGmvPlatformTotal: jest.fn(),
    sumGmvIncurredThisMonth: jest.fn(),
    countActiveShops: jest.fn(),
    countSuspendedShops: jest.fn(),
    countActiveProducts: jest.fn(),
  };

  const rbac = {
    getScope: jest.fn(),
  };

  const users = { resolveStaffBoundShopId: jest.fn() };

  const service = new AdminDashboardService(
    repo as unknown as AdminDashboardRepository,
    rbac as unknown as RbacService,
    users as never,
  );

  const as = (...roles: UserRole[]) => ({ id: 'actor-1', roles });

  beforeEach(() => {
    jest.clearAllMocks();
    users.resolveStaffBoundShopId.mockResolvedValue(null); // N1: platform staff / admin: no shop limit
  });

  it('returns only shopsPending for admin with APPROVE_SELLER scope', async () => {
    rbac.getScope.mockImplementation(
      (_roles: UserRole[], permission: string) => {
        if (permission === 'APPROVE_SELLER') return PermissionScope.APPROVE;
        return PermissionScope.NONE;
      },
    );
    repo.countShopsPending.mockResolvedValue(12);

    const result = await service.build(as(UserRole.ADMIN), new Set(['queues']));

    expect(result.data.queues).toEqual({
      shopsPending: { count: 12, href: '/admin/shops?status=PENDING' },
    });
    expect(result.data.queues?.walletPayoutsPending).toBeUndefined();
    expect(result.data.snapshot).toBeUndefined();
    expect(repo.countWalletPayoutsPending).not.toHaveBeenCalled();
  });

  it('returns settlements and wallet payouts for accountant scopes', async () => {
    rbac.getScope.mockImplementation(
      (_roles: UserRole[], permission: string) => {
        if (permission === 'VIEW_TRANSACT') return PermissionScope.ALL;
        if (permission === 'APPROVE_PAYOUT') return PermissionScope.APPROVE;
        return PermissionScope.NONE;
      },
    );
    repo.countSettlementsPendingReconcile.mockResolvedValue({
      count: 5,
      amount: '1234.56',
    });
    repo.countWalletPayoutsPending.mockResolvedValue({
      count: 1,
      amount: '500.00',
    });

    const result = await service.build(as(UserRole.ACCOUNTANT),
      new Set(['queues']),
    );

    expect(result.data.queues?.settlementsPendingReconcile).toEqual({
      count: 5,
      amount: '1234.56',
      href: '/admin/settlements?status=PENDING_RECONCILE',
    });
    expect(result.data.queues?.walletPayoutsPending).toEqual({
      count: 1,
      amount: '500.00',
      href: '/admin/wallet/payouts?status=PENDING',
    });
  });

  it('UI-15: the orders tile is for roles that can act on an order, with the real RBAC matrix', async () => {
    const real = new AdminDashboardService(repo as unknown as AdminDashboardRepository, new RbacService(), users as never);
    for (const fn of Object.values(repo)) fn.mockResolvedValue({ count: 0, amount: '0.00' });
    repo.countOrdersInbox.mockResolvedValue(3);
    for (const [role, shown] of [
      [UserRole.ACCOUNTANT, false], [UserRole.CS, true], [UserRole.WAREHOUSE, true], [UserRole.ADMIN, true], [UserRole.SUPER_ADMIN, true],
    ] as const) {
      const { data } = await real.build(as(role), new Set(['queues']));
      expect({ role, shown: Boolean(data.queues?.ordersPending) }).toEqual({ role, shown });
    }
  });

  it('omits snapshot when sections=queues only', async () => {
    rbac.getScope.mockReturnValue(PermissionScope.ALL);
    repo.countShopsPending.mockResolvedValue(0);
    repo.countProductsPending.mockResolvedValue(0);
    repo.countOrdersInbox.mockResolvedValue(0);
    repo.countRmaPending.mockResolvedValue(0);
    repo.countSettlementsPendingReconcile.mockResolvedValue({
      count: 0,
      amount: '0.00',
    });
    repo.countSellerPayoutsPending.mockResolvedValue(0);
    repo.countWalletPayoutsPending.mockResolvedValue({
      count: 0,
      amount: '0.00',
    });
    repo.countPromotionsPending.mockResolvedValue(0);
    repo.countDsarSubmitted.mockResolvedValue(0);
    repo.countDsarApprovedAwaitingExecute.mockResolvedValue(0);
    repo.countStaffPending.mockResolvedValue(0);
    repo.countFinanceConfigsPending.mockResolvedValue(0);

    const result = await service.build(as(UserRole.SUPER_ADMIN),
      new Set(['queues']),
    );

    expect(result.data.queues).toBeDefined();
    expect(result.data.snapshot).toBeUndefined();
    expect(repo.countOrdersSince).not.toHaveBeenCalled();
  });

  it('includes snapshot KPIs for super admin with ALL scopes', async () => {
    rbac.getScope.mockReturnValue(PermissionScope.ALL);
    repo.countShopsPending.mockResolvedValue(0);
    repo.countProductsPending.mockResolvedValue(0);
    repo.countOrdersInbox.mockResolvedValue(8);
    repo.countRmaPending.mockResolvedValue(0);
    repo.countSettlementsPendingReconcile.mockResolvedValue({
      count: 0,
      amount: '0.00',
    });
    repo.countSellerPayoutsPending.mockResolvedValue(0);
    repo.countWalletPayoutsPending.mockResolvedValue({
      count: 0,
      amount: '0.00',
    });
    repo.countPromotionsPending.mockResolvedValue(0);
    repo.countDsarSubmitted.mockResolvedValue(0);
    repo.countDsarApprovedAwaitingExecute.mockResolvedValue(0);
    repo.countStaffPending.mockResolvedValue(0);
    repo.countFinanceConfigsPending.mockResolvedValue(0);
    repo.countOrdersSince.mockResolvedValueOnce(23).mockResolvedValueOnce(156);
    repo.sumGmvDeliveredThisMonthUtc.mockResolvedValue('45000.00');
    repo.sumGmvPlatformTotal.mockResolvedValue('120000.00');
    repo.sumGmvIncurredThisMonth.mockResolvedValue('52000.00');
    repo.countActiveShops.mockResolvedValue(120);
    repo.countSuspendedShops.mockResolvedValue(3);
    repo.countActiveProducts.mockResolvedValue(890);

    const result = await service.build(as(UserRole.SUPER_ADMIN),
      new Set(['queues', 'snapshot']),
    );

    expect(result.data.snapshot).toEqual({
      ordersToday: 23,
      ordersThisWeek: 156,
      gmvIncurredThisMonth: '52000.00',
      gmvPlatformTotal: '120000.00',
      gmvDeliveredThisMonth: '45000.00',
      activeShops: 120,
      activeProducts: 890,
      suspendedShops: 3,
    });
    expect(result.data.generatedAt).toEqual(expect.any(String));
  });

  it('BUYER/SELLER SELF/SHOP grants never unlock platform-wide queue counts (INV1)', async () => {
    rbac.getScope.mockImplementation(
      (_roles: UserRole[], permission: string) => {
        if (permission === 'PROCESS_RMA') return PermissionScope.SELF;
        if (permission === 'PAYOUT_SELLER') return PermissionScope.SHOP;
        if (permission === 'VIEW_ORDER') return PermissionScope.SHOP;
        return PermissionScope.NONE;
      },
    );

    const result = await service.build(as(UserRole.BUYER, UserRole.SELLER),
      new Set(['queues', 'snapshot']),
    );

    expect(result.data.queues).toEqual({});
    expect(result.data.snapshot).toEqual({});
    expect(repo.countRmaPending).not.toHaveBeenCalled();
    expect(repo.countSellerPayoutsPending).not.toHaveBeenCalled();
  });

  describe('N1: staff bound to a shop', () => {
    const allScope = () =>
      rbac.getScope.mockImplementation((_roles: UserRole[], permission: string) =>
        ['VIEW_ORDER', 'UPDATE_ORDER', 'VIEW_TRANSACT', 'PROCESS_RMA'].includes(permission)
          ? PermissionScope.ALL
          : permission === 'PAYOUT_SELLER'
            ? PermissionScope.APPROVE
            : PermissionScope.NONE,
      );

    it('every shop-bearing tile is asked for the bound shop only', async () => {
      allScope();
      users.resolveStaffBoundShopId.mockResolvedValue('shop-own');
      repo.countOrdersInbox.mockResolvedValue(1);
      repo.countRmaPending.mockResolvedValue(1);
      repo.countSettlementsPendingReconcile.mockResolvedValue({ count: 1, amount: '1.00' });
      repo.countSellerPayoutsPending.mockResolvedValue(1);
      repo.countOrdersSince.mockResolvedValue(1);
      repo.sumGmvIncurredThisMonth.mockResolvedValue('1.00');
      repo.sumGmvPlatformTotal.mockResolvedValue('1.00');
      repo.sumGmvDeliveredThisMonthUtc.mockResolvedValue('1.00');

      await service.build(as(UserRole.ACCOUNTANT), new Set(['queues', 'snapshot']));

      expect(users.resolveStaffBoundShopId).toHaveBeenCalledWith('actor-1', [UserRole.ACCOUNTANT]);
      expect(repo.countOrdersInbox).toHaveBeenCalledWith('shop-own');
      expect(repo.countRmaPending).toHaveBeenCalledWith('shop-own');
      expect(repo.countSettlementsPendingReconcile).toHaveBeenCalledWith('shop-own');
      expect(repo.countSellerPayoutsPending).toHaveBeenCalledWith('shop-own');
      expect(repo.countOrdersSince).toHaveBeenNthCalledWith(1, expect.any(Date), 'shop-own');
      expect(repo.countOrdersSince).toHaveBeenNthCalledWith(2, expect.any(Date), 'shop-own');
      expect(repo.sumGmvIncurredThisMonth).toHaveBeenCalledWith('shop-own');
      expect(repo.sumGmvPlatformTotal).toHaveBeenCalledWith('shop-own');
      expect(repo.sumGmvDeliveredThisMonthUtc).toHaveBeenCalledWith('shop-own');
    });

    it('platform staff / ADMIN: the repo is asked without a shop', async () => {
      allScope();
      repo.countOrdersInbox.mockResolvedValue(9);
      await service.build(as(UserRole.CS), new Set(['queues']));
      expect(repo.countOrdersInbox).toHaveBeenCalledWith(undefined);
    });

    it('charts and top shops are asked for the bound shop only', async () => {
      allScope();
      users.resolveStaffBoundShopId.mockResolvedValue('shop-own');
      const r = repo as unknown as Record<string, jest.Mock>;
      for (const m of ['gmvTimeSeries', 'ordersTimeSeries', 'orderStatusDistribution', 'topShopsByRevenue']) r[m] = jest.fn().mockResolvedValue([]);

      await service.getGmvChart(as(UserRole.CS), '7d');
      await service.getOrdersChart(as(UserRole.CS), '7d');
      await service.getOrderStatusDistribution(as(UserRole.CS), '7d');
      await service.getTopShops(as(UserRole.CS), { limit: 5 });

      expect(r.gmvTimeSeries).toHaveBeenCalledWith(expect.any(Date), expect.any(Date), 'day', 'shop-own');
      expect(r.ordersTimeSeries).toHaveBeenCalledWith(expect.any(Date), expect.any(Date), 'day', 'shop-own');
      expect(r.orderStatusDistribution).toHaveBeenCalledWith(expect.any(Date), expect.any(Date), 'shop-own');
      expect(r.topShopsByRevenue).toHaveBeenCalledWith(expect.any(Date), expect.any(Date), 5, 'shop-own');
    });
  });
});
