import { CommissionLateOrdersService } from './commission-late-orders.service';
import { QUARTERLY_GLOBAL_POLICY_KEY } from './quarterly-global-fund.job';

function build(opts: {
  order: Record<string, unknown> | null;
  completed: Array<{ periodYearMonth: string; policyKey: string }>;
}) {
  const orders = { findOne: jest.fn(async () => opts.order) };
  const batches = {
    find: jest.fn(async ({ where }: { where: Array<Record<string, string>> }) =>
      opts.completed.filter((b) =>
        where.some(
          (w) => w.periodYearMonth === b.periodYearMonth && w.policyKey === b.policyKey,
        ),
      ),
    ),
  };
  const audit = { warn: jest.fn(), error: jest.fn() };
  const svc = new CommissionLateOrdersService(
    orders as never,
    batches as never,
    {} as never,
    audit as never,
  );
  return { svc, audit };
}

const order = (salesEligibleAt: string) => ({
  id: 'o1',
  shopId: 's1',
  buyerId: 'b1',
  subtotal: '5000.00',
  salesEligibleAt: new Date(salesEligibleAt),
});

describe('late-order visibility (M3)', () => {
  it('eligible inside an already COMPLETED month: recorded with TEAM/LOYALTY missed', async () => {
    const h = build({
      order: order('2026-05-27T10:00:00Z'),
      completed: [{ periodYearMonth: '2026-05', policyKey: 'monthly-commission-v1' }],
    });
    await expect(h.svc.recordIfLate('o1')).resolves.toBe(true);
    expect(h.audit.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'commission.late_order',
        resourceId: 'o1',
        meta: expect.objectContaining({
          periodYearMonth: '2026-05',
          quarter: '2026Q2',
          monthlyClosed: true,
          quarterlyClosed: false,
          missedBy: ['TEAM', 'LOYALTY'],
        }),
      }),
    );
  });

  it('closed quarterly batch adds GLOBAL', async () => {
    const h = build({
      order: order('2026-05-27T10:00:00Z'),
      completed: [{ periodYearMonth: '2026Q2', policyKey: QUARTERLY_GLOBAL_POLICY_KEY }],
    });
    await h.svc.recordIfLate('o1');
    expect(h.audit.warn.mock.calls[0][0].meta.missedBy).toEqual(['GLOBAL']);
  });

  it('open period (no COMPLETED batch): nothing recorded', async () => {
    const h = build({ order: order('2026-07-02T10:00:00Z'), completed: [] });
    await expect(h.svc.recordIfLate('o1')).resolves.toBe(false);
    expect(h.audit.warn).not.toHaveBeenCalled();
  });

  it('uses the GMT+8 month of salesEligibleAt (2026-05-31T17:00Z is June 1 local)', async () => {
    const h = build({
      order: order('2026-05-31T17:00:00Z'),
      completed: [{ periodYearMonth: '2026-05', policyKey: 'monthly-commission-v1' }],
    });
    await expect(h.svc.recordIfLate('o1')).resolves.toBe(false);
  });

  it('a failing lookup never breaks the sales-eligible flow', async () => {
    const h = build({ order: null, completed: [] });
    (h.svc as any).orders.findOne = jest.fn().mockRejectedValue(new Error('db down'));
    await expect(h.svc.handle({ orderId: 'o1' } as never)).resolves.toBeUndefined();
    expect(h.audit.error).toHaveBeenCalled();
  });
});
