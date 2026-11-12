import { UserRole } from '../../common/constants/user-role';
import {
  ForbiddenActionException,
  UserNotFoundException,
} from '../../common/errors/domain.exceptions';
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
  const service = new CsCustomersService(
    {} as never,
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

  it('roles without VIEW_CUST_DATA are rejected; seller without a shop too', async () => {
    await expect(
      service.search({ id: 'x', roles: [UserRole.BUYER] }, {}),
    ).rejects.toBeInstanceOf(ForbiddenActionException);
    shopsOrm.findOne.mockResolvedValue(null);
    await expect(service.search(seller, {})).rejects.toBeInstanceOf(
      ForbiddenActionException,
    );
  });
});
