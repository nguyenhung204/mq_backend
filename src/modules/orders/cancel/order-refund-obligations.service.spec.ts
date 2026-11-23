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
  const qb = {
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getManyAndCount: jest.fn(),
  };
  const repo = { createQueryBuilder: jest.fn(() => qb), findOne: jest.fn() };
  const orderRepo = { findByIds: jest.fn() };
  const users = { findByIds: jest.fn(), resolveStaffBoundShopId: jest.fn() };
  const finance = { id: 'acc-1', roles: [UserRole.ACCOUNTANT] };
  const svc = new OrderRefundObligationsService(repo as never, orderRepo as never, users as never);

  beforeEach(() => {
    jest.clearAllMocks();
    qb.getManyAndCount.mockReset().mockResolvedValue([[row], 1]);
    users.resolveStaffBoundShopId.mockReset().mockResolvedValue(null); // N1: platform staff / admin: no shop limit
    repo.findOne.mockReset().mockResolvedValue(row);
    orderRepo.findByIds.mockReset().mockResolvedValue([
      { id: 'o-1', code: 'ORD-1', status: 'CANCELLED', shopId: 's-1', buyerId: 'b-1' },
    ]);
    users.findByIds.mockReset().mockResolvedValue([{ id: 'b-1', fullName: 'Buyer One' }]);
  });

  it('lists newest first with paging and order/buyer context', async () => {
    const res = await svc.list(finance, { page: 2, pageSize: 10 });
    expect(qb.skip).toHaveBeenCalledWith(10);
    expect(qb.take).toHaveBeenCalledWith(10);
    expect(qb.orderBy).toHaveBeenCalledWith('ob.created_at', 'DESC');
    expect(qb.addOrderBy).toHaveBeenCalledWith('ob.id', 'DESC');
    expect(qb.andWhere).not.toHaveBeenCalled(); // platform: no status, no shop filter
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
    expect(qb.andWhere).toHaveBeenCalledWith('ob.status = :status', { status: 'OPEN' });
  });

  describe('N1: staff bound to a shop', () => {
    it('list is restricted to the orders of the bound shop (SQL filter, so total and paging stay right)', async () => {
      users.resolveStaffBoundShopId.mockResolvedValue('s-1');
      await svc.list(finance, { page: 1, pageSize: 20 });
      expect(users.resolveStaffBoundShopId).toHaveBeenCalledWith('acc-1', [UserRole.ACCOUNTANT]);
      expect(qb.andWhere).toHaveBeenCalledWith(expect.stringContaining('o.shop_id = :bound'), { bound: 's-1' });
    });

    it('detail of an obligation of the own shop is served, of another shop is 404 like a missing one', async () => {
      users.resolveStaffBoundShopId.mockResolvedValue('s-1');
      await expect(svc.getById(finance, 'ob-1')).resolves.toBeDefined();
      users.resolveStaffBoundShopId.mockResolvedValue('s-2');
      await expect(svc.getById(finance, 'ob-1')).rejects.toBeInstanceOf(OrderNotFoundException);
    });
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
      const call = svc.list({ id: 'u', roles: [role] }, { page: 1, pageSize: 10 });
      if (ok) await expect(call).resolves.toBeDefined();
      else await expect(call).rejects.toBeInstanceOf(ForbiddenActionException);
    });

    it('a runtime override giving SELLER SHOP scope on APPROVE_PAYOUT still cannot read', async () => {
      setRuntimePermissionOverrides(
        new Map([[permissionOverrideKey(UserRole.SELLER, Permission.APPROVE_PAYOUT), PermissionScope.SHOP]]),
      );
      await expect(svc.list({ id: 'u', roles: [UserRole.SELLER] }, { page: 1, pageSize: 10 })).rejects.toBeInstanceOf(
        ForbiddenActionException,
      );
      await expect(svc.getById({ id: 'u', roles: [UserRole.SELLER] }, 'ob-1')).rejects.toBeInstanceOf(ForbiddenActionException);
      expect(repo.createQueryBuilder).not.toHaveBeenCalled();
    });
  });
});
