import { AdminWashTradingController } from './admin-wash-trading.controller';
import { AdminOrdersController } from '../admin-orders.controller';

/** N74: the real caller (not a stub) must reach the service-level scope check. */
describe('read controllers pass the authenticated user to the service', () => {
  const user = { id: 'u1', roles: ['ACCOUNTANT'] };

  it('wash-trading list', () => {
    const flags = { list: jest.fn().mockReturnValue('ok') };
    const c = new AdminWashTradingController(flags as never);
    expect(c.list(user as never, { page: 2, pageSize: 5, rule: 'SHARED_BANK_ACCOUNT' } as never)).toBe('ok');
    expect(flags.list).toHaveBeenCalledWith(user, expect.objectContaining({ page: 2, pageSize: 5, rule: 'SHARED_BANK_ACCOUNT' }));
  });

  it('refund-obligation list and detail', () => {
    const refund = { list: jest.fn().mockReturnValue('l'), getById: jest.fn().mockReturnValue('d') };
    const c = new AdminOrdersController({} as never, {} as never, {} as never, {} as never, {} as never, refund as never, {} as never);
    expect(c.listRefundObligations(user as never, { page: 1, pageSize: 10, status: 'OPEN' } as never)).toBe('l');
    expect(refund.list).toHaveBeenCalledWith(user, expect.objectContaining({ status: 'OPEN' }));
    expect(c.getRefundObligation(user as never, 'id-1')).toBe('d');
    expect(refund.getById).toHaveBeenCalledWith(user, 'id-1');
  });
});
