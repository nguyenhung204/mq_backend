import { UserRole } from '../../../common/constants/user-role';
import { Permission, PermissionScope } from '../../../common/constants/permissions';
import {
  clearRuntimePermissionOverrides,
  permissionOverrideKey,
  setRuntimePermissionOverrides,
} from '../../../common/rbac/role-permission.matrix';
import { ForbiddenActionException, OrderNotFoundException } from '../../../common/errors/domain.exceptions';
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
  const finance = { roles: [UserRole.ACCOUNTANT] };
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
    const res = await svc.list(finance, { page: 2, pageSize: 10 });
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
    await svc.list(finance, { page: 1, pageSize: 20, status: RefundObligationStatus.OPEN });
    expect(repo.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: 'OPEN' } }),
    );
  });

  it('detail returns one enriched row, 404 when missing', async () => {
    const res = await svc.getById(finance, 'ob-1');
    expect(res.data.orderCode).toBe('ORD-1');
    repo.findOne.mockResolvedValue(null);
    await expect(svc.getById(finance, 'nope')).rejects.toBeInstanceOf(OrderNotFoundException);
  });

  it('has no mutating methods', () => {
    expect(Object.getOwnPropertyNames(OrderRefundObligationsService.prototype).sort()).toEqual(
      ['assertCanView', 'constructor', 'enrich', 'getById', 'list'],
    );
  });

  describe('F8 service-level scope', () => {
    afterEach(() => clearRuntimePermissionOverrides());

    it.each([
      ['ACCOUNTANT', UserRole.ACCOUNTANT, true],
      ['ADMIN', UserRole.ADMIN, true],
      ['SUPER_ADMIN', UserRole.SUPER_ADMIN, true],
      ['SELLER', UserRole.SELLER, false],
      ['CS', UserRole.CS, false],
      ['WAREHOUSE', UserRole.WAREHOUSE, false],
      ['BUYER', UserRole.BUYER, false],
    ])('%s -> allowed=%s', async (_n, role, ok) => {
      const call = svc.list({ roles: [role] }, { page: 1, pageSize: 10 });
      if (ok) await expect(call).resolves.toBeDefined();
      else await expect(call).rejects.toBeInstanceOf(ForbiddenActionException);
    });

    it('a runtime override giving SELLER SHOP scope on APPROVE_PAYOUT still cannot read', async () => {
      setRuntimePermissionOverrides(
        new Map([[permissionOverrideKey(UserRole.SELLER, Permission.APPROVE_PAYOUT), PermissionScope.SHOP]]),
      );
      await expect(svc.list({ roles: [UserRole.SELLER] }, { page: 1, pageSize: 10 })).rejects.toBeInstanceOf(
        ForbiddenActionException,
      );
      await expect(svc.getById({ roles: [UserRole.SELLER] }, 'ob-1')).rejects.toBeInstanceOf(ForbiddenActionException);
      expect(repo.findAndCount).not.toHaveBeenCalled();
    });
  });
});
