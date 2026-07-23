import { Permission } from '../../../common/constants/permissions';
import { UserRole } from '../../../common/constants/user-role';
import {
  ForbiddenActionException,
  OrderNotFoundException,
} from '../../../common/errors/domain.exceptions';
import { RbacService } from '../../../common/rbac/rbac.service';
import { OrderListView } from '../dto/list-orders-query.dto';
import { OrderAccessService } from './order-access.service';

describe('OrderAccessService', () => {
  const rbac = new RbacService();
  const shopsService = {
    resolveShopForInventoryActor: jest.fn(),
  };
  const access = new OrderAccessService(rbac, shopsService as never);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('assertResourceAccess', () => {
    it('allows buyer+seller to view own purchase via SELF even when best scope is SHOP', async () => {
      await expect(
        access.assertResourceAccess({
          actorId: 'buyer-1',
          actorRoles: [UserRole.BUYER, UserRole.SELLER],
          permission: Permission.VIEW_ORDER,
          buyerId: 'buyer-1',
          shopId: 'other-shop',
          deniedAs: 'not_found',
        }),
      ).resolves.toBeUndefined();

      expect(shopsService.resolveShopForInventoryActor).not.toHaveBeenCalled();
    });

    it('allows seller to view order of own shop via SHOP', async () => {
      shopsService.resolveShopForInventoryActor.mockResolvedValue({
        id: 'shop-1',
      });

      await expect(
        access.assertResourceAccess({
          actorId: 'seller-1',
          actorRoles: [UserRole.BUYER, UserRole.SELLER],
          permission: Permission.VIEW_ORDER,
          buyerId: 'other-buyer',
          shopId: 'shop-1',
          deniedAs: 'not_found',
        }),
      ).resolves.toBeUndefined();
    });

    it('masks as ORDER_NOT_FOUND when neither SELF nor SHOP matches', async () => {
      shopsService.resolveShopForInventoryActor.mockResolvedValue({
        id: 'shop-1',
      });

      await expect(
        access.assertResourceAccess({
          actorId: 'seller-1',
          actorRoles: [UserRole.BUYER, UserRole.SELLER],
          permission: Permission.VIEW_ORDER,
          buyerId: 'other-buyer',
          shopId: 'other-shop',
          deniedAs: 'not_found',
        }),
      ).rejects.toBeInstanceOf(OrderNotFoundException);
    });

    it('allows admin ALL without shop resolve', async () => {
      await expect(
        access.assertResourceAccess({
          actorId: 'admin-1',
          actorRoles: [UserRole.ADMIN],
          permission: Permission.VIEW_ORDER,
          buyerId: 'anyone',
          shopId: 'any-shop',
        }),
      ).resolves.toBeUndefined();

      expect(shopsService.resolveShopForInventoryActor).not.toHaveBeenCalled();
    });
  });

  describe('resolveListFilter', () => {
    it('defaults buyer+seller to SHOP only (seller inbox), not OR purchases', async () => {
      shopsService.resolveShopForInventoryActor.mockResolvedValue({
        id: 'shop-1',
      });

      await expect(
        access.resolveListFilter(
          'user-1',
          [UserRole.BUYER, UserRole.SELLER],
          Permission.VIEW_ORDER,
        ),
      ).resolves.toEqual({ shopId: 'shop-1' });
    });

    it('view=buyer returns purchases for dual role', async () => {
      await expect(
        access.resolveListFilter(
          'user-1',
          [UserRole.BUYER, UserRole.SELLER],
          Permission.VIEW_ORDER,
          OrderListView.BUYER,
        ),
      ).resolves.toEqual({ buyerId: 'user-1' });

      expect(shopsService.resolveShopForInventoryActor).not.toHaveBeenCalled();
    });

    it('view=shop returns shop sales for dual role', async () => {
      shopsService.resolveShopForInventoryActor.mockResolvedValue({
        id: 'shop-1',
      });

      await expect(
        access.resolveListFilter(
          'user-1',
          [UserRole.BUYER, UserRole.SELLER],
          Permission.VIEW_ORDER,
          OrderListView.SHOP,
        ),
      ).resolves.toEqual({ shopId: 'shop-1' });
    });

    it('returns buyerId only for pure buyer', async () => {
      await expect(
        access.resolveListFilter(
          'user-1',
          [UserRole.BUYER],
          Permission.VIEW_ORDER,
        ),
      ).resolves.toEqual({ buyerId: 'user-1' });
    });

    it('forbids when permission missing', async () => {
      await expect(
        access.resolveListFilter(
          'user-1',
          [UserRole.GUEST],
          Permission.VIEW_ORDER,
        ),
      ).rejects.toBeInstanceOf(ForbiddenActionException);
    });
  });
});
