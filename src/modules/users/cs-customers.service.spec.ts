import { UserRole } from '../../common/constants/user-role';
import {
  ForbiddenActionException,
  UserNotFoundException,
} from '../../common/errors/domain.exceptions';
import { Permission, PermissionScope } from '../../common/constants/permissions';
import {
  clearRuntimePermissionOverrides,
  permissionOverrideKey,
  setRuntimePermissionOverrides,
} from '../../common/rbac/role-permission.matrix';
import { RbacService } from '../../common/rbac/rbac.service';
import { CsCustomersService } from './cs-customers.service';

describe('CsCustomersService (N2: seller sees only own-shop customers)', () => {
  const qb = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
  };
  const usersOrm = {
    createQueryBuilder: jest.fn(() => qb),
    findOne: jest.fn(),
  };
  const ordersOrm = {
    count: jest.fn(),
    find: jest.fn().mockResolvedValue([]),
    findAndCount: jest.fn().mockResolvedValue([[], 0]),
  };
  const rmaOrm = { count: jest.fn().mockResolvedValue(0) };
  const shopsOrm = { findOne: jest.fn() };
  const usersService = { resolveStaffBoundShopId: jest.fn() };
  const service = new CsCustomersService(
    usersService as never,
    new RbacService(),
    usersOrm as never,
    ordersOrm as never,
    rmaOrm as never,
    shopsOrm as never,
  );

  const seller = { id: 'seller-1', roles: [UserRole.SELLER] };
  const cs = { id: 'cs-1', roles: [UserRole.CS] };
  const buyerUser = { id: 'b1', status: 'ACTIVE', email: 'b@x.io' };

  beforeEach(() => {
    jest.clearAllMocks();
    shopsOrm.findOne.mockResolvedValue({ id: 'shop-1', ownerId: 'seller-1' });
    usersService.resolveStaffBoundShopId.mockResolvedValue(null); // platform staff unless a test binds one
    usersOrm.findOne.mockResolvedValue(buyerUser);
    ordersOrm.find.mockResolvedValue([]);
    ordersOrm.findAndCount.mockResolvedValue([[], 0]);
  });

  it('seller search is restricted to buyers who ordered from the own shop', async () => {
    await service.search(seller, { q: 'a' });
    const clause = qb.andWhere.mock.calls.find(([sql]) =>
      String(sql).includes('EXISTS'),
    );
    expect(clause?.[1]).toEqual({ shopId: 'shop-1' });
  });

  it('C4: the status filter selects ACTIVE, LOCKED and PENDING_ACTIVATION (unclaimed sub-accounts), nothing else', async () => {
    for (const status of ['ACTIVE', 'LOCKED', 'PENDING_ACTIVATION']) {
      qb.andWhere.mockClear();
      await service.search(cs, { status });
      expect(qb.andWhere.mock.calls.some(([sql, p]) => String(sql).includes('u.status = :status') && (p as { status: string }).status === status)).toBe(true);
    }
    qb.andWhere.mockClear();
    await service.search(cs, { status: 'DELETED' });
    expect(qb.andWhere.mock.calls.some(([sql]) => String(sql).includes('u.status = :status'))).toBe(false);
  });

  it('N1: CS bound to a shop is limited to that shop customers (EXISTS clause, no seller lookup)', async () => {
    usersService.resolveStaffBoundShopId.mockResolvedValueOnce('shop-bound');
    await service.search(cs, {});
    expect(usersService.resolveStaffBoundShopId).toHaveBeenCalledWith('cs-1', [UserRole.CS]);
    expect(
      qb.andWhere.mock.calls.some(([sql]) => String(sql).includes('EXISTS')),
    ).toBe(true);
    expect(shopsOrm.findOne).not.toHaveBeenCalled();
  });

  it('N1: CS bound to a shop gets "not found" for a customer who never ordered in that shop', async () => {
    usersService.resolveStaffBoundShopId.mockResolvedValueOnce('shop-bound');
    ordersOrm.count.mockResolvedValue(0);
    await expect(service.getDetail(cs, 'b1')).rejects.toBeInstanceOf(UserNotFoundException);
    expect(ordersOrm.count).toHaveBeenCalledWith({ where: { buyerId: 'b1', shopId: 'shop-bound' } });
  });

  it('CS search is unrestricted', async () => {
    await service.search(cs, {});
    expect(
      qb.andWhere.mock.calls.some(([sql]) => String(sql).includes('EXISTS')),
    ).toBe(false);
    expect(shopsOrm.findOne).not.toHaveBeenCalled();
  });

  it('seller cannot read detail or orders of a buyer who never ordered there', async () => {
    ordersOrm.count.mockResolvedValue(0);
    await expect(service.getDetail(seller, 'b1')).rejects.toBeInstanceOf(
      UserNotFoundException,
    );
    await expect(
      service.getOrders(seller, 'b1', { page: 1, pageSize: 20 }),
    ).rejects.toBeInstanceOf(UserNotFoundException);
    expect(usersOrm.findOne).not.toHaveBeenCalled();
  });

  it('seller detail and orders are filtered to the own shop', async () => {
    ordersOrm.count.mockResolvedValue(2);
    await service.getDetail(seller, 'b1');
    expect(ordersOrm.find).toHaveBeenCalledWith(
      expect.objectContaining({ where: { buyerId: 'b1', shopId: 'shop-1' } }),
    );
    await service.getOrders(seller, 'b1', { page: 1, pageSize: 20 });
    expect(ordersOrm.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({ where: { buyerId: 'b1', shopId: 'shop-1' } }),
    );
  });

  it('CS detail is not shop-filtered', async () => {
    await service.getDetail(cs, 'b1');
    expect(ordersOrm.find).toHaveBeenCalledWith(
      expect.objectContaining({ where: { buyerId: 'b1' } }),
    );
  });

  it('C3a: the staff customer detail shows the region the customer has chosen', async () => {
    usersOrm.findOne.mockResolvedValue({ ...buyerUser, regionCode: 'VN' });
    const res = (await service.getDetail(cs, 'b1')) as { data: { regionCode?: string } };
    expect(res.data.regionCode).toBe('VN');
  });

  it('roles without VIEW_CUST_DATA are rejected; seller without a shop too', async () => {
    await expect(
      service.search({ id: 'x', roles: [UserRole.BUYER] }, {}),
    ).rejects.toBeInstanceOf(ForbiddenActionException);
    shopsOrm.findOne.mockResolvedValue(null);
    await expect(service.search(seller, {})).rejects.toBeInstanceOf(
      ForbiddenActionException,
    );
  });

  // C07/C09: the shop id must reach every count, not just "has any order".
  describe('shop-id propagation', () => {
    beforeEach(() => {
      // Buyer b1 ordered only at shop-2, never at the seller's shop-1.
      ordersOrm.count.mockImplementation(
        async ({ where }: { where: { buyerId: string; shopId?: string } }) =>
          where.buyerId === 'b1' && where.shopId === 'shop-2' ? 3 : 0,
      );
    });

    it('C07: buyer with orders only at another shop is not found for detail and orders', async () => {
      await expect(service.getDetail(seller, 'b1')).rejects.toBeInstanceOf(
        UserNotFoundException,
      );
      await expect(
        service.getOrders(seller, 'b1', { page: 1, pageSize: 20 }),
      ).rejects.toBeInstanceOf(UserNotFoundException);
      expect(ordersOrm.count).toHaveBeenCalledWith({
        where: { buyerId: 'b1', shopId: 'shop-1' },
      });
    });

    it('C09: RMA and order counts in the detail keep the shop filter', async () => {
      ordersOrm.count.mockImplementation(async () => 2);
      await service.getDetail(seller, 'b1');
      expect(rmaOrm.count).toHaveBeenCalledWith({
        where: { buyerId: 'b1', shopId: 'shop-1' },
      });
      // the stats order count is the second call (first is the access check)
      expect(ordersOrm.count).toHaveBeenLastCalledWith({
        where: { buyerId: 'b1', shopId: 'shop-1' },
      });
    });
  });

  it('C24: APPROVE scope stays unrestricted (no shop lookup, no EXISTS clause)', async () => {
    setRuntimePermissionOverrides(
      new Map([
        [
          permissionOverrideKey(UserRole.ACCOUNTANT, Permission.VIEW_CUST_DATA),
          PermissionScope.APPROVE,
        ],
      ]),
    );
    try {
      await service.search({ id: 'a1', roles: [UserRole.ACCOUNTANT] }, {});
      expect(shopsOrm.findOne).not.toHaveBeenCalled();
      expect(
        qb.andWhere.mock.calls.some(([sql]) => String(sql).includes('EXISTS')),
      ).toBe(false);
    } finally {
      clearRuntimePermissionOverrides();
    }
  });

  it('M-7: any non-platform scope is shop-restricted (fail closed), even SELF via override', async () => {
    setRuntimePermissionOverrides(
      new Map([
        [
          permissionOverrideKey(UserRole.BUYER, Permission.VIEW_CUST_DATA),
          PermissionScope.SELF,
        ],
      ]),
    );
    try {
      shopsOrm.findOne.mockResolvedValue(null);
      await expect(
        service.search({ id: 'b9', roles: [UserRole.BUYER] }, {}),
      ).rejects.toBeInstanceOf(ForbiddenActionException);
      expect(shopsOrm.findOne).toHaveBeenCalled();
    } finally {
      clearRuntimePermissionOverrides();
    }
  });
});
