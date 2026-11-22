import { OrderRefundCommissionListener } from './order-refund-commission.listener';

describe('OrderRefundCommissionListener (C1-1)', () => {
  const run = async (impl: () => Promise<unknown>) => {
    const audit = { info: jest.fn(), error: jest.fn() };
    const commissions = { reconcileRefundForOrder: jest.fn(impl) };
    const l = new OrderRefundCommissionListener(commissions as never, audit as never);
    await l.handle({ orderId: 'o1', rmaId: 'r1' } as never);
    return { audit, commissions };
  };

  it('passes the order and the triggering RMA; audits the outcome', async () => {
    const { audit, commissions } = await run(async () => ({ rows: 2, reversed: 2, parked: 0 }));
    expect(commissions.reconcileRefundForOrder).toHaveBeenCalledWith('o1', 'r1');
    expect(audit.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'commission.refund.reconcile',
        outcome: 'success',
        meta: { rmaId: 'r1', rows: 2, reversed: 2, parked: 0 },
      }),
    );
  });

  it('rows found but nothing reversed (parked / already applied): not a success', async () => {
    const { audit } = await run(async () => ({ rows: 1, reversed: 0, parked: 1 }));
    expect(audit.info.mock.calls[0][0].outcome).toBe('denied');
  });

  it('an error is audited and never thrown (the hourly sweep retries)', async () => {
    const { audit } = await run(async () => {
      throw new Error('db down');
    });
    expect(audit.error).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'failure', reason: 'db down' }),
    );
  });
});
