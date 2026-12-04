import { CommissionLedgerStatus, CommissionType } from '../../common/constants/commission.constants';
import { MlmService } from '../mlm/mlm.service';
import { summarizePendingByType } from './dto/commission-report.types';
import { MonthlyCommissionJob } from './monthly-commission.job';

describe('M4 pending (held) commissions are counted separately', () => {
  it('summarizePendingByType sums per type and in total, CREDITED not involved', () => {
    const r = summarizePendingByType([
      { type: CommissionType.TEAM, payoutAmount: '100.50' },
      { type: CommissionType.TEAM, payoutAmount: '0.50' },
      { type: CommissionType.REFERRAL, payoutAmount: '9.00' },
    ]);
    expect(r.pendingAmount).toBe('110.00');
    expect(r.pending.TEAM).toEqual({ count: 2, amount: '101.00' });
    expect(r.pending.REFERRAL).toEqual({ count: 1, amount: '9.00' });
    expect(r.pending.GLOBAL).toEqual({ count: 0, amount: '0.00' });
    expect(summarizePendingByType([]).pendingAmount).toBe('0.00');
  });

  it('monthly overview: held TEAM rows show in pending*, credited stays 0, action becomes RE_RUN_IDEMPOTENT', async () => {
    const qb = (raw: unknown[]) => {
      const q: any = {};
      for (const m of ['select', 'addSelect', 'where', 'andWhere', 'groupBy', 'addGroupBy', 'orderBy', 'limit'])
        q[m] = jest.fn(() => q);
      q.getRawMany = jest.fn(async () => raw);
      return q;
    };
    const ordersQb = qb([{ yearMonth: '2026-05', orderCount: '3', gmv: '30000' }]);
    const ledgerQb = qb([
      { yearMonth: '2026-05', type: 'TEAM', status: 'PENDING', cnt: '2', payout: '1200.50' },
    ]);
    const job = new MonthlyCommissionJob(
      { createQueryBuilder: () => ordersQb } as never,
      {} as never, {} as never, {} as never,
      { createQueryBuilder: () => ledgerQb } as never,
      {} as never, {} as never, {} as never, {} as never, {} as never,
      { get: async () => false } as never,
    );
    const [row] = await job.listMonthlyOverview(1);
    expect(row.credited.teamCount).toBe(0);
    expect(row.credited.teamPayoutTotal).toBe('0.00');
    expect(row.pending).toEqual({
      teamCount: 2,
      teamPayoutTotal: '1200.50',
      loyaltyCount: 0,
      loyaltyPayoutTotal: '0.00',
    });
    expect(row.pendingAmount).toBe('1200.50');
    expect(ledgerQb.andWhere).toHaveBeenCalledWith('c.type IN (:...types)', {
      types: [CommissionType.TEAM, CommissionType.LOYALTY],
    });
    expect(row.suggestedAction).toBe('RE_RUN_IDEMPOTENT');
    expect(ledgerQb.andWhere).toHaveBeenCalledWith('c.status IN (:...statuses)', {
      statuses: [CommissionLedgerStatus.CREDITED, CommissionLedgerStatus.PENDING],
    });
  });

  it('MLM tree: earned stays CREDITED-only, pendingAmount is separate', async () => {
    const qb: any = {};
    for (const m of ['select', 'addSelect', 'where', 'andWhere', 'setParameters', 'groupBy'])
      qb[m] = jest.fn(() => qb);
    qb.getRawMany = jest.fn(async () => [
      { userId: 'u1', earned: '10', pending: '90.5' },
      { userId: 'u2', earned: '0', pending: '5' },
    ]);
    const svc = new MlmService(
      { createQueryBuilder: () => qb } as never,
      {} as never, {} as never, {} as never, {} as never,
    );
    const { earned, pending } = await (svc as any).getEarningsBulk(['u1', 'u2']);
    expect(earned.get('u1')).toBe('10.00');
    expect(pending.get('u1')).toBe('90.50');
    expect(earned.get('u2')).toBe('0.00');
    expect(pending.get('u2')).toBe('5.00');
  });
});
