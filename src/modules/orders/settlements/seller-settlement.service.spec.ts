import { PermissionScope } from '../../../common/constants/permissions';
import { SettlementStatus } from '../../../common/constants/settlement-status';
import { UserRole } from '../../../common/constants/user-role';
import { ForbiddenActionException } from '../../../common/errors/domain.exceptions';
import { SellerSettlementService } from './seller-settlement.service';

describe('SellerSettlementService', () => {
  const settlementRepo = {
    list: jest.fn(),
    sumAmount: jest.fn(),
  };
  const shopsService = {
    resolveShopForInventoryActor: jest.fn(),
    resolveStaffBoundShopId: jest.fn(),
  };
  const rbac = {
    can: jest.fn(),
    getScope: jest.fn(),
  };

  const service = new SellerSettlementService(
    settlementRepo as never,
    shopsService as never,
    rbac as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    shopsService.resolveStaffBoundShopId.mockResolvedValue(null); // N1: platform staff / admin: no shop limit
    rbac.can.mockReturnValue(true);
    settlementRepo.list.mockResolvedValue({
      items: [
        {
          id: 's1',
          shopId: 'shop-1',
          orderId: 'ord-1',
          orderCode: 'ORD-SEED-DELIVERED',
          amount: '29.99',
          currency: 'TWD',
          status: SettlementStatus.PENDING_RECONCILE,
          createdAt: new Date('2026-01-01'),
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    settlementRepo.sumAmount.mockResolvedValue('29.99');
    shopsService.resolveShopForInventoryActor.mockResolvedValue({
      id: 'shop-1',
    });
  });

  it('lists seller shop settlements with summary', async () => {
    rbac.getScope.mockReturnValue(PermissionScope.SHOP);

    const result = await service.listForActor('seller-1', [UserRole.SELLER], {
      page: 1,
      pageSize: 20,
    });

    expect(settlementRepo.list).toHaveBeenCalledWith(
      expect.objectContaining({
        shopId: 'shop-1',
        status: SettlementStatus.PENDING_RECONCILE,
      }),
    );
    expect(result.data.items[0].orderCode).toBe('ORD-SEED-DELIVERED');
    expect(result.data.items[0].amount).toBe(29.99);
    expect(result.data.meta).toEqual({
      page: 1,
      pageSize: 20,
      total: 1,
      totalPages: 1,
      pendingTotal: 29.99,
      status: SettlementStatus.PENDING_RECONCILE,
      currency: 'TWD',
    });
  });

  it('forbids buyer SELF from seller settlements inbox', async () => {
    rbac.getScope.mockReturnValue(PermissionScope.SELF);

    await expect(
      service.listForActor('buyer-1', [UserRole.BUYER], {
        page: 1,
        pageSize: 20,
      }),
    ).rejects.toBeInstanceOf(ForbiddenActionException);
  });

  it('admin list requires ALL scope', async () => {
    rbac.getScope.mockReturnValue(PermissionScope.SHOP);

    await expect(
      service.listAdmin('u1', [UserRole.SELLER], { page: 1, pageSize: 20 }),
    ).rejects.toBeInstanceOf(ForbiddenActionException);
  });

  it('admin list can filter by shopId', async () => {
    rbac.getScope.mockReturnValue(PermissionScope.ALL);

    await service.listAdmin('u1', [UserRole.ADMIN], {
      page: 1,
      pageSize: 20,
      shopId: 'shop-9',
    });

    expect(settlementRepo.list).toHaveBeenCalledWith(
      expect.objectContaining({ shopId: 'shop-9' }),
    );
  });

  it('N1: a staff account bound to a shop lists that shop only, whatever shopId it asks for', async () => {
    rbac.getScope.mockReturnValue(PermissionScope.ALL);
    shopsService.resolveStaffBoundShopId.mockResolvedValue('shop-own');

    await service.listAdmin('acc-1', [UserRole.ACCOUNTANT], { page: 1, pageSize: 20, shopId: 'shop-9' });

    expect(shopsService.resolveStaffBoundShopId).toHaveBeenCalledWith('acc-1', [UserRole.ACCOUNTANT]);
    expect(settlementRepo.list).toHaveBeenCalledWith(expect.objectContaining({ shopId: 'shop-own' }));
    expect(settlementRepo.sumAmount).toHaveBeenCalledWith(expect.objectContaining({ shopId: 'shop-own' }));
  });
});
