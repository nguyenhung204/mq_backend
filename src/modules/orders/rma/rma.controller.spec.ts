import { AdminRmaController } from './admin-rma.controller';
import { RmaController } from './rma.controller';

/** C1-3: both approve routes hand refundAmount to the service (seller included). */
describe('RMA approve routes pass refundAmount (C1-3)', () => {
  const user = { id: 'u1', roles: ['SELLER'] } as never;

  it('seller route', async () => {
    const approve = jest.fn().mockResolvedValue({ ok: true });
    const ctrl = new RmaController({ approve } as never);
    await ctrl.approve(user, '11111111-1111-4111-8111-111111111111', { note: 'n', refundAmount: '12.50' });
    expect(approve).toHaveBeenCalledWith('u1', ['SELLER'], '11111111-1111-4111-8111-111111111111', 'n', '12.50');
  });

  it('admin route', async () => {
    const approve = jest.fn().mockResolvedValue({ ok: true });
    const ctrl = new AdminRmaController({ approve } as never);
    await ctrl.approve(user, '11111111-1111-4111-8111-111111111111', { refundAmount: '1.00' });
    expect(approve).toHaveBeenCalledWith('u1', ['SELLER'], '11111111-1111-4111-8111-111111111111', undefined, '1.00');
  });
});
