import { EVENT_LISTENER_METADATA } from '@nestjs/event-emitter/dist/constants';
import { RMA_WINDOW_DAYS } from '../../common/constants/order.constants';
import {
  ORDER_DELIVERED_EVENT,
  ORDER_SALES_ELIGIBLE_EVENT,
} from '../../common/constants/order-events';
import { OrderStatus } from '../../common/constants/order-status';
import {
  REFERRAL_MIN_ORDER_SUBTOTAL_TWD,
  REFERRAL_RATE_CAP,
} from '../../common/constants/commission.constants';
import { AdminDashboardRepository } from '../admin-dashboard/admin-dashboard.repository';
import { ReferralCommissionListener } from './referral-commission.listener';
import { OrderSalesEligibilityService } from '../orders/shared/order-sales-eligibility.service';
import { SellerDashboardRepository } from '../seller-dashboard/seller-dashboard.repository';
import { MonthlyCommissionJob } from './monthly-commission.job';
import { QuarterlyGlobalFundJob } from './quarterly-global-fund.job';
import {
  monthRangeSettlement,
  quarterRangeSettlement,
  wallClockSettlement,
} from './settlement-time';

/**
 * Contract: dashboard "ghi nhận" = same GMV the commission/settlement stack uses.
 *
 * Recognized GMV =
 *   SUM(subtotal)
 *   WHERE sales_eligible_at IS NOT NULL
 *     AND status != REFUNDED
 *     AND sales_eligible_at ∈ [monthStart, monthEnd)  // GMT+8 settlement month
 *
 * sales_eligible_at is set only when:
 *   paidAt ∧ DELIVERED ∧ deliveredAt ∧ now ≥ deliveredAt + 7d ∧ no active RMA
 *
 * Settlement insert + ORDER_SALES_ELIGIBLE (referral) fire at that same moment —
 * not on PAID / DELIVERED.
 */
function chainQb(rawOne: { gmv: string } = { gmv: '0.00' }) {
  const qb: Record<string, jest.Mock> = {};
  const passthrough = () => qb;
  qb.select = jest.fn(passthrough);
  qb.addSelect = jest.fn(passthrough);
  qb.where = jest.fn(passthrough);
  qb.andWhere = jest.fn(passthrough);
  qb.getRawOne = jest.fn().mockResolvedValue(rawOne);
  qb.getMany = jest.fn().mockResolvedValue([]);
  return qb;
}

function unused(): never {
  return {} as never;
}

function andWhereSql(qb: Record<string, jest.Mock>): string[] {
  return qb.andWhere.mock.calls.map((c) => String(c[0]));
}

describe('Recognized GMV contract — dashboard = commission = settlement', () => {
  const frozenNow = new Date('2026-08-13T14:00:00.000Z');

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(frozenNow);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('gate: salesEligibleAt = deliveredAt + RMA_WINDOW_DAYS (7 UTC days)', () => {
    expect(RMA_WINDOW_DAYS).toBe(7);
    const eligibility = new OrderSalesEligibilityService(
      unused(),
      unused(),
      unused(),
      unused(),
      unused(),
      unused(),
    );
    const deliveredAt = new Date('2026-08-01T10:00:00.000Z');
    expect(eligibility.rmaWindowEndsAt(deliveredAt).toISOString()).toBe(
      '2026-08-08T10:00:00.000Z',
    );
  });

  it('end-of-month delivery is recognized in the NEXT GMT+8 month (TIME-001)', () => {
    const eligibility = new OrderSalesEligibilityService(
      unused(),
      unused(),
      unused(),
      unused(),
      unused(),
      unused(),
    );
    // 31 Aug 16:00 GMT+8 → still August; +7d → 7 Sep 16:00 GMT+8
    const deliveredAt = new Date('2026-08-31T08:00:00.000Z');
    const eligibleAt = eligibility.rmaWindowEndsAt(deliveredAt);
    expect(eligibleAt.toISOString()).toBe('2026-09-07T08:00:00.000Z');

    const aug = monthRangeSettlement('2026-08');
    const sep = monthRangeSettlement('2026-09');
    expect(eligibleAt >= aug.start && eligibleAt < aug.end).toBe(false);
    expect(eligibleAt >= sep.start && eligibleAt < sep.end).toBe(true);
  });

  it('admin recognized KPI uses sales_eligible_at + settlement month + exclude REFUNDED', async () => {
    const qb = chainQb({ gmv: '45000.00' });
    const repo = new AdminDashboardRepository(
      unused(),
      unused(),
      { createQueryBuilder: () => qb } as never,
      unused(),
      unused(),
      unused(),
      unused(),
      unused(),
      unused(),
      unused(),
      unused(),
    );

    const gmv = await repo.sumGmvDeliveredThisMonthUtc();
    expect(gmv).toBe('45000.00');

    const { y, m } = wallClockSettlement(frozenNow);
    const { start, end } = monthRangeSettlement(
      `${y}-${String(m).padStart(2, '0')}`,
    );
    expect(qb.where).toHaveBeenCalledWith('o.sales_eligible_at IS NOT NULL');
    expect(qb.andWhere).toHaveBeenCalledWith('o.status != :refunded', {
      refunded: OrderStatus.REFUNDED,
    });
    expect(qb.andWhere).toHaveBeenCalledWith('o.sales_eligible_at >= :start', {
      start,
    });
    expect(qb.andWhere).toHaveBeenCalledWith('o.sales_eligible_at < :end', {
      end,
    });
    expect(andWhereSql(qb).join(' ')).not.toContain('delivered_at');
  });

  it('admin incurred KPI uses delivered_at (ops) — not the commission gate', async () => {
    const qb = chainQb({ gmv: '52000.00' });
    const repo = new AdminDashboardRepository(
      unused(),
      unused(),
      { createQueryBuilder: () => qb } as never,
      unused(),
      unused(),
      unused(),
      unused(),
      unused(),
      unused(),
      unused(),
      unused(),
    );

    await repo.sumGmvIncurredThisMonth();

    expect(qb.where).toHaveBeenCalledWith('o.delivered_at IS NOT NULL');
    expect(andWhereSql(qb).some((s) => s.includes('delivered_at'))).toBe(true);
    expect(andWhereSql(qb).join(' ')).not.toContain('sales_eligible_at');
  });

  it('seller recognized KPI uses the same sales_eligible_at filter as admin/commission', async () => {
    const qb = chainQb({ gmv: '5000.00' });
    qb.getRawOne.mockResolvedValue({ revenue: '5000.00', orderCount: '2' });
    const repo = new SellerDashboardRepository(
      { createQueryBuilder: () => qb } as never,
      unused(),
      unused(),
      unused(),
      unused(),
    );

    const { start, end } = monthRangeSettlement('2026-08');
    const result = await repo.eligibleRevenueInRange('shop-1', start, end);

    expect(result.revenue).toBe('5000.00');
    expect(qb.andWhere).toHaveBeenCalledWith(
      'o.sales_eligible_at IS NOT NULL',
    );
    expect(qb.andWhere).toHaveBeenCalledWith('o.status != :refunded', {
      refunded: OrderStatus.REFUNDED,
    });
    expect(qb.andWhere).toHaveBeenCalledWith('o.sales_eligible_at >= :from', {
      from: start,
    });
    expect(qb.andWhere).toHaveBeenCalledWith('o.sales_eligible_at < :to', {
      to: end,
    });
  });

  it('GLOBAL fund GMV = recognized GMV (sales_eligible_at in settlement quarter)', async () => {
    const qb = chainQb({ gmv: '100000.00' });
    const job = new QuarterlyGlobalFundJob(
      { createQueryBuilder: () => qb } as never,
      { find: jest.fn().mockResolvedValue([]) } as never,
      { find: jest.fn().mockResolvedValue([]) } as never,
      unused(),
      {
        findOne: jest.fn().mockResolvedValue({ id: 'already' }),
        find: jest.fn().mockResolvedValue([]),
        save: jest.fn(),
        create: jest.fn(),
      } as never,
      // a frozen rank snapshot exists (payGlobalFunds never captures one itself)
      { find: jest.fn().mockResolvedValue([{ userId: 'u1', mlmRank: 5, accountStatus: 'ACTIVE' }]), save: jest.fn(), create: jest.fn() } as never,
      { findOne: jest.fn().mockResolvedValue({ asOf: new Date() }) } as never,
      { creditIdempotent: jest.fn() } as never,
      { getGlobalFundTiers: jest.fn().mockResolvedValue([5]) } as never,
      { getGlobalFundPercent: jest.fn().mockResolvedValue(0.02) } as never,
      unused(),
      { info: jest.fn(), error: jest.fn() } as never,
      { toUser: jest.fn(), toPayoutStaff: jest.fn() } as never,
    );

    await job.payGlobalFunds('2026Q3', {
      periodKey: '2026Q3',
      asOf: new Date(),
    } as never);

    const { start, end } = quarterRangeSettlement('2026Q3');
    expect(qb.where).toHaveBeenCalledWith('o.sales_eligible_at IS NOT NULL');
    expect(qb.andWhere).toHaveBeenCalledWith('o.status != :refunded', {
      refunded: OrderStatus.REFUNDED,
    });
    expect(qb.andWhere).toHaveBeenCalledWith('o.sales_eligible_at >= :start', {
      start,
    });
    expect(qb.andWhere).toHaveBeenCalledWith('o.sales_eligible_at < :end', {
      end,
    });
  });

  it('TEAM snapshot PV loads the same recognized-month orders', async () => {
    const qb = chainQb();
    const job = new MonthlyCommissionJob(
      { createQueryBuilder: () => qb } as never,
      { find: jest.fn().mockResolvedValue([]) } as never,
      { find: jest.fn().mockResolvedValue([]) } as never,
      {
        find: jest.fn().mockResolvedValue([]),
        save: jest.fn(),
        create: jest.fn((x: unknown) => x),
      } as never,
      unused(),
      unused(),
      unused(),
      unused(),
      unused(),
      unused(),
      { get: async () => false } as never,
    );

    await job.computeSnapshots('2026-08');

    const { start, end } = monthRangeSettlement('2026-08');
    expect(qb.where).toHaveBeenCalledWith('o.sales_eligible_at IS NOT NULL');
    expect(qb.andWhere).toHaveBeenCalledWith('o.status != :refunded', {
      refunded: OrderStatus.REFUNDED,
    });
    expect(qb.andWhere).toHaveBeenCalledWith('o.sales_eligible_at >= :start', {
      start,
    });
    expect(qb.andWhere).toHaveBeenCalledWith('o.sales_eligible_at < :end', {
      end,
    });
  });

  it('referral listener is bound to ORDER_SALES_ELIGIBLE, not DELIVERED', () => {
    expect(ORDER_SALES_ELIGIBLE_EVENT).toBe('order.sales_eligible');
    expect(ORDER_DELIVERED_EVENT).toBe('order.delivered');
    expect(ORDER_SALES_ELIGIBLE_EVENT).not.toBe(ORDER_DELIVERED_EVENT);

    const meta = Reflect.getMetadata(
      EVENT_LISTENER_METADATA,
      ReferralCommissionListener.prototype.handle,
    ) as Array<{ event?: string | string[] }> | undefined;
    const bound = meta?.[0]?.event;
    const event = Array.isArray(bound) ? bound[0] : bound;
    expect(event).toBe(ORDER_SALES_ELIGIBLE_EVENT);

    expect(REFERRAL_MIN_ORDER_SUBTOTAL_TWD).toBe(2000);
    expect(REFERRAL_RATE_CAP).toBe(0.1);
  });
});
