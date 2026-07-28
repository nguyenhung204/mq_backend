import { PromotionScope } from '../../../common/constants/promotion-scope';
import { PromotionStatus } from '../../../common/constants/promotion-status';
import { PromotionType } from '../../../common/constants/promotion-type';
import { ShopStatus } from '../../../common/constants/shop-status';
import { UserRole } from '../../../common/constants/user-role';
import { UserStatus } from '../../../common/constants/user-status';
import {
  PromoCodeRequiredException,
  PromoInvalidScopeException,
  PromoInvalidSkuException,
  PromoNotPendingException,
} from '../../../common/errors/domain.exceptions';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { VariantRepository } from '../../inventory/variant.repository';
import { NotificationsService } from '../../notifications/notifications.service';
import { CategoriesRepository } from '../../products/categories/categories.repository';
import { ShopsRepository } from '../../shops/shops.repository';
import { Promotion } from '../entities/promotion.entity';
import { PromotionsRepository } from './promotions.repository';
import { PromotionsService } from './promotions.service';

describe('PromotionsService', () => {
  const promotionsRepo = {
    insert: jest.fn(),
    save: jest.fn(),
    findById: jest.fn(),
    findByCode: jest.fn(),
    list: jest.fn(),
    findExpiredActive: jest.fn(),
    markExpired: jest.fn(),
  };
  const shopsRepo = {
    findByOwnerId: jest.fn(),
    findById: jest.fn(),
  };
  const variantRepo = {
    findByShopAndSkus: jest.fn(),
    findBySkus: jest.fn(),
  };
  const categoriesRepo = {
    findByIds: jest.fn(),
  };
  const notifications = { create: jest.fn() };
  const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

  const service = new PromotionsService(
    promotionsRepo as unknown as PromotionsRepository,
    shopsRepo as unknown as ShopsRepository,
    variantRepo as unknown as VariantRepository,
    categoriesRepo as unknown as CategoriesRepository,
    notifications as unknown as NotificationsService,
    audit as unknown as AuditLogger,
  );

  const seller: AuthUser = {
    id: 'seller-1',
    email: 'seller@example.com',
    roles: [UserRole.SELLER],
    status: UserStatus.ACTIVE,
  };

  const admin: AuthUser = {
    id: 'admin-1',
    email: 'admin@example.com',
    roles: [UserRole.ADMIN],
    status: UserStatus.ACTIVE,
  };

  const baseDto = {
    name: 'Summer sale',
    type: PromotionType.PERCENT,
    discountValue: '10',
    startAt: '2026-08-01T00:00:00.000Z',
    endAt: '2026-08-31T00:00:00.000Z',
    skus: ['SKU-1'],
  };

  beforeEach(() => {
    jest.clearAllMocks();
    shopsRepo.findByOwnerId.mockResolvedValue({
      id: 'shop-1',
      ownerId: seller.id,
      status: ShopStatus.APPROVED,
      isSuspended: false,
    });
    categoriesRepo.findByIds.mockResolvedValue([{ id: 'cat-1' }]);
  });

  describe('createSeller', () => {
    it('creates PENDING targeted promo when SKUs belong to shop', async () => {
      variantRepo.findByShopAndSkus.mockResolvedValue([{ sku: 'SKU-1' }]);
      promotionsRepo.insert.mockImplementation(async (data) => ({
        id: 'promo-1',
        ...data,
        rejectionReason: null,
        createdAt: new Date('2026-07-01T00:00:00.000Z'),
        updatedAt: new Date('2026-07-01T00:00:00.000Z'),
      }));

      const result = await service.createSeller(seller, baseDto);

      expect(result.data.status).toBe(PromotionStatus.PENDING);
      expect(result.data.scopeType).toBe(PromotionScope.TARGETED);
      expect(promotionsRepo.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          shopId: 'shop-1',
          status: PromotionStatus.PENDING,
        }),
      );
    });

    it('rejects when SKU is not in seller shop', async () => {
      variantRepo.findByShopAndSkus.mockResolvedValue([]);
      await expect(service.createSeller(seller, baseDto)).rejects.toBeInstanceOf(
        PromoInvalidSkuException,
      );
    });

    it('rejects when neither SKU nor category provided', async () => {
      await expect(
        service.createSeller(seller, { ...baseDto, skus: [] }),
      ).rejects.toBeInstanceOf(PromoInvalidScopeException);
    });

    it('creates FREE_SHIP with discountValue 0 and no code', async () => {
      variantRepo.findByShopAndSkus.mockResolvedValue([{ sku: 'SKU-1' }]);
      promotionsRepo.insert.mockImplementation(async (data) => ({
        id: 'promo-fs',
        ...data,
        rejectionReason: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }));

      const result = await service.createSeller(seller, {
        ...baseDto,
        type: PromotionType.FREE_SHIP,
        discountValue: undefined,
      });

      expect(result.data.type).toBe(PromotionType.FREE_SHIP);
      expect(result.data.discountValue).toBe('0');
      expect(result.data.code).toBeNull();
    });

    it('requires code for VOUCHER', async () => {
      variantRepo.findByShopAndSkus.mockResolvedValue([{ sku: 'SKU-1' }]);
      await expect(
        service.createSeller(seller, {
          ...baseDto,
          type: PromotionType.VOUCHER,
          discountValue: '5.00',
        }),
      ).rejects.toBeInstanceOf(PromoCodeRequiredException);
    });

    it('creates VOUCHER with normalized uppercase code', async () => {
      variantRepo.findByShopAndSkus.mockResolvedValue([{ sku: 'SKU-1' }]);
      promotionsRepo.findByCode.mockResolvedValue(null);
      promotionsRepo.insert.mockImplementation(async (data) => ({
        id: 'promo-v',
        ...data,
        rejectionReason: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }));

      const result = await service.createSeller(seller, {
        ...baseDto,
        type: PromotionType.VOUCHER,
        discountValue: '5.00',
        code: 'summer10',
      });

      expect(result.data.type).toBe(PromotionType.VOUCHER);
      expect(result.data.code).toBe('SUMMER10');
      expect(promotionsRepo.insert).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'SUMMER10', discountValue: '5.00' }),
      );
    });
  });

  describe('createAdmin', () => {
    it('creates ACTIVE PLATFORM promo without skus', async () => {
      promotionsRepo.insert.mockImplementation(async (data) => ({
        id: 'promo-2',
        ...data,
        rejectionReason: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }));

      const result = await service.createAdmin(admin, {
        ...baseDto,
        skus: undefined,
        scopeType: PromotionScope.PLATFORM,
      });

      expect(result.data.status).toBe(PromotionStatus.ACTIVE);
      expect(result.data.scopeType).toBe(PromotionScope.PLATFORM);
      expect(result.data.skus).toEqual([]);
    });

    it('requires SKU or category for TARGETED', async () => {
      await expect(
        service.createAdmin(admin, {
          ...baseDto,
          skus: [],
          scopeType: PromotionScope.TARGETED,
        }),
      ).rejects.toBeInstanceOf(PromoInvalidScopeException);
    });
  });

  describe('approve / reject', () => {
    const pending: Promotion = {
      id: 'promo-1',
      shopId: 'shop-1',
      createdByUserId: seller.id,
      name: 'Summer sale',
      type: PromotionType.PERCENT,
      discountValue: '10',
      budget: null,
      startAt: new Date(baseDto.startAt),
      endAt: new Date(baseDto.endAt),
      scopeType: PromotionScope.TARGETED,
      skus: ['SKU-1'],
      categoryIds: [],
      status: PromotionStatus.PENDING,
      rejectionReason: null,
      code: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    it('approves PENDING → ACTIVE and notifies seller', async () => {
      promotionsRepo.findById.mockResolvedValue({ ...pending });
      promotionsRepo.save.mockImplementation(async (p) => p);
      shopsRepo.findById.mockResolvedValue({
        id: 'shop-1',
        ownerId: seller.id,
      });

      const result = await service.approve(admin.id, pending.id);

      expect(result.data.status).toBe(PromotionStatus.ACTIVE);
      expect(notifications.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: seller.id,
          type: 'PROMOTION_APPROVED',
          meta: expect.objectContaining({
            promotionId: pending.id,
            shopId: 'shop-1',
          }),
        }),
      );
    });

    it('rejects PENDING with reason', async () => {
      promotionsRepo.findById.mockResolvedValue({ ...pending });
      promotionsRepo.save.mockImplementation(async (p) => p);
      shopsRepo.findById.mockResolvedValue({
        id: 'shop-1',
        ownerId: seller.id,
      });

      const result = await service.reject(admin.id, pending.id, 'Budget too high');

      expect(result.data.status).toBe(PromotionStatus.REJECTED);
      expect(result.data.rejectionReason).toBe('Budget too high');
    });

    it('fails approve when not PENDING', async () => {
      promotionsRepo.findById.mockResolvedValue({
        ...pending,
        status: PromotionStatus.ACTIVE,
      });
      await expect(service.approve(admin.id, pending.id)).rejects.toBeInstanceOf(
        PromoNotPendingException,
      );
    });
  });

  describe('expireDuePromotions', () => {
    it('marks expired ACTIVE promos', async () => {
      promotionsRepo.findExpiredActive.mockResolvedValue([
        { id: 'p1' },
        { id: 'p2' },
      ]);
      promotionsRepo.markExpired.mockResolvedValue(2);

      const count = await service.expireDuePromotions();
      expect(count).toBe(2);
      expect(promotionsRepo.markExpired).toHaveBeenCalledWith(['p1', 'p2']);
    });
  });
});
