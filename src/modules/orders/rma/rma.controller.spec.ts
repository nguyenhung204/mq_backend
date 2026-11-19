import { AdminRmaController } from './admin-rma.controller';
import { RmaController } from './rma.controller';

/** C1-3: the seller route hands refundAmount to the service; the admin route only for ADMIN / SUPER_ADMIN (review M1). */
describe('RMA approve routes and refundAmount (C1-3)', () => {
  const user = { id: 'u1', roles: ['SELLER'] } as never;

  it('seller route', async () => {
    const approve = jest.fn().mockResolvedValue({ ok: true });
    const ctrl = new RmaController({ approve } as never);
    await ctrl.approve(user, '11111111-1111-4111-8111-111111111111', { note: 'n', refundAmount: '12.50' });
    expect(approve).toHaveBeenCalledWith('u1', ['SELLER'], '11111111-1111-4111-8111-111111111111', 'n', '12.50');
  });

  const RMA = '11111111-1111-4111-8111-111111111111';

  it.each([['ADMIN'], ['SUPER_ADMIN']])('admin route: %s may send refundAmount', async (role) => {
    const approve = jest.fn().mockResolvedValue({ ok: true });
    const ctrl = new AdminRmaController({ approve } as never);
    await ctrl.approve({ id: 'a1', roles: [role] } as never, RMA, { refundAmount: '1.00' });
    expect(approve).toHaveBeenCalledWith('a1', [role], RMA, undefined, '1.00');
  });

  it.each([['CS'], ['WAREHOUSE'], ['SELLER'], ['ACCOUNTANT'], ['CS', 'WAREHOUSE']])(
    'admin route: %s cannot send refundAmount (RMA_REFUND_AMOUNT_INVALID), nothing is approved',
    async (...roles) => {
      const approve = jest.fn();
      const ctrl = new AdminRmaController({ approve } as never);
      await expect(ctrl.approve({ id: 'c1', roles } as never, RMA, { refundAmount: '1.00' })).rejects.toMatchObject({
        response: { error: { code: 'RMA_REFUND_AMOUNT_INVALID' } },
      });
      expect(approve).not.toHaveBeenCalled();
    },
  );

  it('admin route: CS / WAREHOUSE may still approve the full remaining amount (no refundAmount)', async () => {
    const approve = jest.fn().mockResolvedValue({ ok: true });
    const ctrl = new AdminRmaController({ approve } as never);
    await ctrl.approve({ id: 'c1', roles: ['CS'] } as never, RMA, { note: 'ok' });
    expect(approve).toHaveBeenCalledWith('c1', ['CS'], RMA, 'ok', undefined);
  });
});
