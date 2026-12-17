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
    resolveStaffBoundShopId: jest.fn().mockResolvedValue(null),
    isShopOwner: jest.fn(),
  };
  const access = new OrderAccessService(rbac, shopsService as never);

  beforeEach(() => {
    jest.clearAllMocks();
    shopsService.resolveStaffBoundShopId.mockResolvedValue(null); // platform staff unless a test binds one (--randomize safe)
  });

  describe('hideFromStrangers', () => {
    const record = { buyerId: 'buyer-1', shopId: 'shop-1' };
    const check = () =>
      access.hideFromStrangers('seller-1', [UserRole.SELLER], record, new OrderNotFoundException());
    beforeEach(() => shopsService.resolveShopForInventoryActor.mockRejectedValue(new Error('shop not eligible')));

    it('the owner of a suspended shop is not a stranger to its orders', async () => {
      shopsService.isShopOwner.mockResolvedValue(true);
      await expect(check()).resolves.toBeUndefined();
      expect(shopsService.isShopOwner).toHaveBeenCalledWith('seller-1', 'shop-1');
    });

    it('anyone else gets the same answer as for an unknown id', async () => {
      shopsService.isShopOwner.mockResolvedValue(false);
      await expect(check()).rejects.toBeInstanceOf(OrderNotFoundException);
    });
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

    describe('N1: staff bound to a shop (users.shop_id) are confined like a seller', () => {
      const base = {
        permission: Permission.VIEW_ORDER,
        buyerId: 'anyone',
        deniedAs: 'not_found' as const,
      };

      it('refuses a bound CS on another shop, serves the same CS on its own shop', async () => {
        shopsService.resolveStaffBoundShopId.mockResolvedValue('shop-1');
        const cs = { actorId: 'cs-1', actorRoles: [UserRole.CS], ...base };
        await expect(access.assertResourceAccess({ ...cs, shopId: 'shop-2' })).rejects.toBeInstanceOf(OrderNotFoundException);
        await expect(access.assertResourceAccess({ ...cs, shopId: 'shop-1' })).resolves.toBeUndefined();
        expect(shopsService.resolveStaffBoundShopId).toHaveBeenCalledWith('cs-1', [UserRole.CS]);
      });

      it('APPROVE scope (allowApprove) is confined too', async () => {
        shopsService.resolveStaffBoundShopId.mockResolvedValue('shop-1');
        await expect(
          access.assertResourceAccess({
            actorId: 'cs-1', actorRoles: [UserRole.CS], permission: Permission.CANCEL_ORDER, buyerId: 'x', shopId: 'shop-2', allowApprove: true,
          }),
        ).rejects.toBeInstanceOf(ForbiddenActionException);
      });

      it('a bound staff member keeps the SELF check on a purchase of their own', async () => {
        shopsService.resolveStaffBoundShopId.mockResolvedValue('shop-1');
        await expect(
          access.assertResourceAccess({ actorId: 'u-1', actorRoles: [UserRole.BUYER, UserRole.CS], ...base, buyerId: 'u-1', shopId: 'shop-2' }),
        ).resolves.toBeUndefined();
      });

      it('platform staff (no shop) reach every shop', async () => {
        shopsService.resolveStaffBoundShopId.mockResolvedValue(null);
        await expect(
          access.assertResourceAccess({ actorId: 'wh-1', actorRoles: [UserRole.WAREHOUSE], ...base, shopId: 'shop-2' }),
        ).resolves.toBeUndefined();
      });

      it('lists: bound staff get their shop filter, platform staff none', async () => {
        shopsService.resolveStaffBoundShopId.mockResolvedValue('shop-1');
        await expect(access.resolveListFilter('cs-1', [UserRole.CS], Permission.VIEW_ORDER)).resolves.toEqual({ shopId: 'shop-1' });
        shopsService.resolveStaffBoundShopId.mockResolvedValue(null);
        await expect(access.resolveListFilter('cs-1', [UserRole.CS], Permission.VIEW_ORDER)).resolves.toEqual({});
      });

      it('UI-14: view=buyer ("my orders") is the own purchases of a staff member, bound to a shop or not', async () => {
        for (const bound of [null, 'shop-1']) {
          shopsService.resolveStaffBoundShopId.mockResolvedValue(bound);
          for (const role of [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.ACCOUNTANT, UserRole.CS, UserRole.WAREHOUSE]) {
            await expect(
              access.resolveListFilter('staff-1', [role], Permission.VIEW_ORDER, OrderListView.BUYER),
            ).resolves.toEqual({ buyerId: 'staff-1' });
          }
        }
      });

      it('assertStaffShopConfinement: refuses another shop for a bound actor, nothing for platform / admin', async () => {
        shopsService.resolveStaffBoundShopId.mockResolvedValue('shop-1');
        await expect(access.assertStaffShopConfinement('wh-1', [UserRole.WAREHOUSE], 'shop-2')).rejects.toBeInstanceOf(ForbiddenActionException);
        await expect(access.assertStaffShopConfinement('wh-1', [UserRole.WAREHOUSE], 'shop-1')).resolves.toBeUndefined();
        shopsService.resolveStaffBoundShopId.mockResolvedValue(null);
        await expect(access.assertStaffShopConfinement('wh-1', [UserRole.WAREHOUSE], 'shop-2')).resolves.toBeUndefined();
      });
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
