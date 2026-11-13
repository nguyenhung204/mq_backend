import { OrderNotFoundException } from '../../../common/errors/domain.exceptions';
import { RefundObligationStatus } from '../entities/order-refund-obligation.entity';
import { OrderRefundObligationsService } from './order-refund-obligations.service';

describe('OrderRefundObligationsService (read only)', () => {
  const row = {
    id: 'ob-1',
    orderId: 'o-1',
    amount: '1500.00',
    currency: 'TWD',
    reason: 'Out of stock after payment',
    createdBy: 'staff-1',
    status: RefundObligationStatus.OPEN,
    createdAt: new Date('2026-11-01T00:00:00Z'),
  };
  const repo = { findAndCount: jest.fn(), findOne: jest.fn() };
  const orderRepo = { findByIds: jest.fn() };
  const users = { findByIds: jest.fn() };
  const svc = new OrderRefundObligationsService(repo as never, orderRepo as never, users as never);

  beforeEach(() => {
    repo.findAndCount.mockReset().mockResolvedValue([[row], 1]);
    repo.findOne.mockReset().mockResolvedValue(row);
    orderRepo.findByIds.mockReset().mockResolvedValue([
      { id: 'o-1', code: 'ORD-1', status: 'CANCELLED', shopId: 's-1', buyerId: 'b-1' },
    ]);
    users.findByIds.mockReset().mockResolvedValue([{ id: 'b-1', fullName: 'Buyer One' }]);
  });

  it('lists newest first with paging and order/buyer context', async () => {
    const res = await svc.list({ page: 2, pageSize: 10 });
    expect(repo.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 10, take: 10, where: {}, order: { createdAt: 'DESC', id: 'DESC' } }),
    );
    expect(res.data.meta.total).toBe(1);
    expect(res.data.items[0]).toEqual(
      expect.objectContaining({
        id: 'ob-1',
        orderCode: 'ORD-1',
        orderStatus: 'CANCELLED',
        shopId: 's-1',
        buyerName: 'Buyer One',
        amount: '1500.00',
        currency: 'TWD',
        status: 'OPEN',
      }),
    );
  });

  it('filters by status', async () => {
    await svc.list({ page: 1, pageSize: 20, status: RefundObligationStatus.OPEN });
    expect(repo.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: 'OPEN' } }),
    );
  });

  it('detail returns one enriched row, 404 when missing', async () => {
    const res = await svc.getById('ob-1');
    expect(res.data.orderCode).toBe('ORD-1');
    repo.findOne.mockResolvedValue(null);
    await expect(svc.getById('nope')).rejects.toBeInstanceOf(OrderNotFoundException);
  });

  it('has no mutating methods', () => {
    expect(Object.getOwnPropertyNames(OrderRefundObligationsService.prototype).sort()).toEqual(
      ['constructor', 'enrich', 'getById', 'list'],
    );
  });
});
