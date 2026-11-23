import { UserRole } from '../../../common/constants/user-role';
import { UserStatus } from '../../../common/constants/user-status';
import {
  ForbiddenActionException,
  ShopNotFoundException,
} from '../../../common/errors/domain.exceptions';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { PlatformFeePeriodMarksService } from './platform-fee-period-marks.service';

describe('PlatformFeePeriodMarksService.list (A1)', () => {
  const qb = {
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue([]),
  };
  const marks = { createQueryBuilder: jest.fn(() => qb) };
  const shopsRepo = { findByOwnerId: jest.fn(), findById: jest.fn() };
  const usersService = { resolveStaffBoundShopId: jest.fn() };
  const service = new PlatformFeePeriodMarksService(
    marks as never,
    shopsRepo as never,
    { info: jest.fn() } as never,
    usersService as never,
  );
  const user = (roles: UserRole[]): AuthUser => ({
    id: 'u1',
    email: 'u@x.io',
    roles,
    status: UserStatus.ACTIVE,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    usersService.resolveStaffBoundShopId.mockResolvedValue(null); // N1: platform staff / admin: no shop limit
    shopsRepo.findByOwnerId.mockResolvedValue({ id: 'shop-own' });
  });

  it('seller list is forced to the own shop', async () => {
    await service.list(user([UserRole.SELLER]), {});
    expect(qb.andWhere).toHaveBeenCalledWith('m.shopId = :shopId', {
      shopId: 'shop-own',
    });
  });

  it('seller asking for another shop gets not-found', async () => {
    await expect(
      service.list(user([UserRole.SELLER]), { shopId: 'shop-other' }),
    ).rejects.toBeInstanceOf(ShopNotFoundException);
    expect(marks.createQueryBuilder).not.toHaveBeenCalled();
  });

  it('seller without a shop is forbidden; buyer is forbidden', async () => {
    shopsRepo.findByOwnerId.mockResolvedValue(null);
    await expect(
      service.list(user([UserRole.SELLER]), {}),
    ).rejects.toBeInstanceOf(ForbiddenActionException);
    await expect(
      service.list(user([UserRole.BUYER]), {}),
    ).rejects.toBeInstanceOf(ForbiddenActionException);
  });

  it('accountant lists any shop without a filter', async () => {
    await service.list(user([UserRole.ACCOUNTANT]), { shopId: 'shop-other' });
    expect(qb.andWhere).toHaveBeenCalledWith('m.shopId = :shopId', {
      shopId: 'shop-other',
    });
    expect(shopsRepo.findByOwnerId).not.toHaveBeenCalled();
  });

  describe('N1: accountant bound to a shop', () => {
    beforeEach(() => usersService.resolveStaffBoundShopId.mockResolvedValue('shop-own'));

    it('list is forced to the bound shop; another shop is not-found', async () => {
      await service.list(user([UserRole.ACCOUNTANT]), {});
      expect(qb.andWhere).toHaveBeenCalledWith('m.shopId = :shopId', { shopId: 'shop-own' });
      await expect(service.list(user([UserRole.ACCOUNTANT]), { shopId: 'shop-other' })).rejects.toBeInstanceOf(ShopNotFoundException);
    });

    it('markCollected on another shop is not-found and writes nothing; on the own shop it is served', async () => {
      const save = jest.fn().mockImplementation(async (r) => ({ id: 'm1', markedAt: new Date(), ...r }));
      const m = { findOne: jest.fn().mockResolvedValue(null), create: jest.fn((r) => r), save };
      const svc = new PlatformFeePeriodMarksService(m as never, shopsRepo as never, { info: jest.fn() } as never, usersService as never);
      shopsRepo.findById.mockResolvedValue({ id: 'shop-own' });
      await expect(svc.markCollected(user([UserRole.ACCOUNTANT]), 'shop-other', '2026-10')).rejects.toBeInstanceOf(ShopNotFoundException);
      expect(save).not.toHaveBeenCalled();
      await expect(svc.markCollected(user([UserRole.ACCOUNTANT]), 'shop-own', '2026-10')).resolves.toBeDefined();
      expect(save).toHaveBeenCalledTimes(1);
    });
  });
});
