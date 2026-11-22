import { AdminRmaController } from './admin-rma.controller';
import { RmaController } from './rma.controller';

/** C1-3: both routes hand refundAmount to RmaService.approve, which owns the role gate (review M1). */
describe('RMA approve routes and refundAmount (C1-3)', () => {
  const user = { id: 'u1', roles: ['SELLER'] } as never;

  it('seller route', async () => {
    const approve = jest.fn().mockResolvedValue({ ok: true });
    const ctrl = new RmaController({ approve } as never);
    await ctrl.approve(user, '11111111-1111-4111-8111-111111111111', { note: 'n', refundAmount: '12.50' });
    expect(approve).toHaveBeenCalledWith('u1', ['SELLER'], '11111111-1111-4111-8111-111111111111', 'n', '12.50');
  });

  it('admin route also passes it through (the role gate lives in RmaService.approve, covered in rma.partial-refund.spec)', async () => {
    const approve = jest.fn().mockResolvedValue({ ok: true });
    const ctrl = new AdminRmaController({ approve } as never);
    await ctrl.approve({ id: 'c1', roles: ['CS'] } as never, '11111111-1111-4111-8111-111111111111', { refundAmount: '1.00' });
    expect(approve).toHaveBeenCalledWith('c1', ['CS'], '11111111-1111-4111-8111-111111111111', undefined, '1.00');
  });
});
