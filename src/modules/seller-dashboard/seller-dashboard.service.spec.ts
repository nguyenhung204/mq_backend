import { Permission } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import { RbacService } from '../../common/rbac/rbac.service';
import {
  monthRangeSettlement,
  previousYearMonthSettlement,
  wallClockSettlement,
} from '../commission/settlement-time';
import { ShopsService } from '../shops/shops.service';
import { SellerDashboardRepository } from './seller-dashboard.repository';
import { SellerDashboardService } from './seller-dashboard.service';

describe('SellerDashboardService — incurred vs recognized', () => {
  const repo = {
    incurredRevenueInRange: jest.fn(),
    eligibleRevenueInRange: jest.fn(),
    countOrdersByStatus: jest.fn(),
    rmaRate: jest.fn(),
  };
  const rbac = { can: jest.fn() };
  const shopsService = { resolveShopForInventoryActor: jest.fn() };

  const service = new SellerDashboardService(
    repo as unknown as SellerDashboardRepository,
    rbac as unknown as RbacService,
    shopsService as unknown as ShopsService,
  );

  const frozenNow = new Date('2026-08-13T14:00:00.000Z');

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(frozenNow);
    rbac.can.mockImplementation(
      (_roles: UserRole[], permission: Permission) =>
        permission === Permission.VIEW_ORDER,
    );
    shopsService.resolveShopForInventoryActor.mockResolvedValue({
      id: 'shop-1',
    });
    repo.countOrdersByStatus.mockResolvedValue([]);
    repo.rmaRate.mockResolvedValue({
      totalRma: 0,
      totalDelivered: 0,
      rmaRatePercent: null,
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('growth is on recognized (eligible) revenue; incurred is a separate KPI', async () => {
    repo.incurredRevenueInRange.mockResolvedValue({
      revenue: '8000.00',
      orderCount: 4,
    });
    repo.eligibleRevenueInRange
      .mockResolvedValueOnce({ revenue: '5000.00', orderCount: 2 })
      .mockResolvedValueOnce({ revenue: '4000.00', orderCount: 2 });

    const result = await service.build(
      'seller-1',
      [UserRole.SELLER],
      new Set(['summary']),
      {},
    );

    expect(result.data.summary).toEqual(
      expect.objectContaining({
        revenueIncurredThisMonth: '8000.00',
        revenueThisMonth: '5000.00',
        revenueLastMonth: '4000.00',
        revenueGrowthPercent: 25,
      }),
    );

    const { y, m } = wallClockSettlement(frozenNow);
    const thisMonth = monthRangeSettlement(
      `${y}-${String(m).padStart(2, '0')}`,
    );
    const lastMonth = monthRangeSettlement(
      previousYearMonthSettlement(frozenNow),
    );

    expect(repo.incurredRevenueInRange).toHaveBeenCalledWith(
      'shop-1',
      thisMonth.start,
      frozenNow,
    );
    expect(repo.eligibleRevenueInRange).toHaveBeenNthCalledWith(
      1,
      'shop-1',
      thisMonth.start,
      frozenNow,
    );
    expect(repo.eligibleRevenueInRange).toHaveBeenNthCalledWith(
      2,
      'shop-1',
      lastMonth.start,
      thisMonth.start,
    );
  });
});
