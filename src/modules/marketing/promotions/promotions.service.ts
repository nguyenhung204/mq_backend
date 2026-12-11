import { Injectable } from '@nestjs/common';
import { NotificationType } from '../../../common/constants/notification-type';
import { Permission, PermissionScope } from '../../../common/constants/permissions';
import { PromotionScope } from '../../../common/constants/promotion-scope';
import { PromotionStatus } from '../../../common/constants/promotion-status';
import { ShopStatus } from '../../../common/constants/shop-status';
import {
  CategoryNotFoundException,
  ForbiddenActionException,
  PromoCodeRequiredException,
  PromoCodeTakenException,
  PromoDiscountRequiredException,
  PromoInvalidScopeException,
  PromoInvalidSkuException,
  PromoInvalidWindowException,
  PromoNotFoundException,
  PromoNotPendingException,
  ShopNotApprovedException,
  ShopNotFoundException,
} from '../../../common/errors/domain.exceptions';
import { toPaginatedData } from '../../../common/pagination';
import { parseStrictDecimalString } from '../../../common/money/money.util';
import { resolvePermissionScope } from '../../../common/rbac/role-permission.matrix';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { VariantRepository } from '../../inventory/variant.repository';
import { NotificationCenter } from '../../notifications/notification-center.service';
import { CategoriesRepository } from '../../products/categories/categories.repository';
import { ShopsRepository } from '../../shops/shops.repository';
import {
  CreatePromotionDto,
  UpdatePromotionDto,
} from '../dto/promotion.dto';
import { Promotion } from '../entities/promotion.entity';
import { PROMO_EXPIRY_BATCH_SIZE } from '../marketing.constants';
import {
  ListPromotionsFilter,
  PromotionsRepository,
} from './promotions.repository';
import { PromotionType } from '../../../common/constants/promotion-type';

@Injectable()
export class PromotionsService {
  constructor(
    private readonly promotionsRepo: PromotionsRepository,
    private readonly shopsRepo: ShopsRepository,
    private readonly variantRepo: VariantRepository,
    private readonly categoriesRepo: CategoriesRepository,
    private readonly notificationCenter: NotificationCenter,
    private readonly audit: AuditLogger,
  ) {}

  async createSeller(actor: AuthUser, dto: CreatePromotionDto) {
    const shop = await this.requireApprovedShop(actor.id);
    const skus = this.normalizeSkus(dto.skus);
    const categoryIds = this.normalizeCategoryIds(dto.categoryIds);

    if (skus.length === 0 && categoryIds.length === 0) {
      throw new PromoInvalidScopeException(
        'Seller promotions require at least one SKU or category',
      );
    }

    await this.assertSellerSkus(shop.id, skus);
    await this.assertCategoriesExist(categoryIds);
    this.assertWindow(dto.startAt, dto.endAt);
    const { discountValue, code } = await this.resolveTypeFields(dto);

    const saved = await this.promotionsRepo.insert({
      shopId: shop.id,
      createdByUserId: actor.id,
      name: dto.name.trim(),
      type: dto.type,
      discountValue,
      code,
      budget: dto.budget ?? null,
      startAt: new Date(dto.startAt),
      endAt: new Date(dto.endAt),
      scopeType: PromotionScope.TARGETED,
      skus,
      categoryIds,
      status: PromotionStatus.PENDING,
    });

    this.audit.info({
      action: 'promo.create',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'promotion',
      resourceId: saved.id,
      meta: { shopId: shop.id, status: saved.status },
    });

    return {
      message: 'Promotion saved',
      data: this.toView(saved),
    };
  }

  async createAdmin(actor: AuthUser, dto: CreatePromotionDto) {
    this.assertAdminManagePromo(actor);
    const scopeType = dto.scopeType ?? PromotionScope.PLATFORM;
    const skus = this.normalizeSkus(dto.skus);
    const categoryIds = this.normalizeCategoryIds(dto.categoryIds);

    if (scopeType === PromotionScope.PLATFORM) {
      if (skus.length > 0 || categoryIds.length > 0) {
        throw new PromoInvalidScopeException(
          'PLATFORM scope must not include skus or categoryIds',
        );
      }
    } else {
      if (skus.length === 0 && categoryIds.length === 0) {
        throw new PromoInvalidScopeException();
      }
      await this.assertAdminSkusExist(skus);
      await this.assertCategoriesExist(categoryIds);
    }

    this.assertWindow(dto.startAt, dto.endAt);
    const { discountValue, code } = await this.resolveTypeFields(dto);

    const saved = await this.promotionsRepo.insert({
      shopId: null,
      createdByUserId: actor.id,
      name: dto.name.trim(),
      type: dto.type,
      discountValue,
      code,
      budget: dto.budget ?? null,
      startAt: new Date(dto.startAt),
      endAt: new Date(dto.endAt),
      scopeType,
      skus: scopeType === PromotionScope.PLATFORM ? [] : skus,
      categoryIds: scopeType === PromotionScope.PLATFORM ? [] : categoryIds,
      status: PromotionStatus.ACTIVE,
    });

    this.audit.info({
      action: 'admin.promo.create',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'promotion',
      resourceId: saved.id,
      meta: { scopeType, status: saved.status },
    });

    return {
      message: 'Promotion saved',
      data: this.toView(saved),
    };
  }

  async updateSeller(
    actor: AuthUser,
    promotionId: string,
    dto: UpdatePromotionDto,
  ) {
    const shop = await this.requireApprovedShop(actor.id);
    const promo = await this.findOrFail(promotionId);
    // another shop's promotion answers like an unknown id
    if (promo.shopId !== shop.id) {
      throw new PromoNotFoundException();
    }
    if (promo.status !== PromotionStatus.PENDING) {
      throw new PromoNotPendingException();
    }

    await this.applyUpdate(promo, dto, {
      forceScope: PromotionScope.TARGETED,
      validateSkusAsSellerShopId: shop.id,
    });

    const saved = await this.promotionsRepo.save(promo);
    this.audit.info({
      action: 'promo.update',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'promotion',
      resourceId: saved.id,
      meta: { shopId: shop.id },
    });

    return {
      message: 'Promotion updated',
      data: this.toView(saved),
    };
  }

  async updateAdmin(
    actor: AuthUser,
    promotionId: string,
    dto: UpdatePromotionDto,
  ) {
    this.assertAdminManagePromo(actor);
    const promo = await this.findOrFail(promotionId);
    await this.applyUpdate(promo, dto, {
      allowPlatformScope: true,
      validateSkusAsAdmin: true,
    });

    const saved = await this.promotionsRepo.save(promo);
    this.audit.info({
      action: 'admin.promo.update',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'promotion',
      resourceId: saved.id,
    });

    return {
      message: 'Promotion updated',
      data: this.toView(saved),
    };
  }

  async listSeller(actor: AuthUser, filter: ListPromotionsFilter) {
    const shop = await this.requireApprovedShop(actor.id);
    const result = await this.promotionsRepo.list({
      ...filter,
      shopId: shop.id,
    });
    return {
      message: 'Promotions retrieved successfully',
      data: toPaginatedData(
        result.items.map((p) => this.toView(p)),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async listAdmin(filter: ListPromotionsFilter) {
    const result = await this.promotionsRepo.list(filter);
    return {
      message: 'Promotions retrieved successfully',
      data: toPaginatedData(
        result.items.map((p) => this.toView(p)),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async getSeller(actor: AuthUser, promotionId: string) {
    const shop = await this.requireApprovedShop(actor.id);
    const promo = await this.findOrFail(promotionId);
    // another shop's promotion answers like an unknown id
    if (promo.shopId !== shop.id) {
      throw new PromoNotFoundException();
    }
    return {
      message: 'Promotion retrieved successfully',
      data: this.toView(promo),
    };
  }

  async getAdmin(promotionId: string) {
    const promo = await this.findOrFail(promotionId);
    return {
      message: 'Promotion retrieved successfully',
      data: this.toView(promo),
    };
  }

  async approve(actorId: string, promotionId: string) {
    const promo = await this.findOrFail(promotionId);
    if (promo.status !== PromotionStatus.PENDING) {
      throw new PromoNotPendingException();
    }

    promo.status = PromotionStatus.ACTIVE;
    promo.rejectionReason = null;
    const saved = await this.promotionsRepo.save(promo);

    await this.notifySeller(saved, {
      title: 'Promotion approved',
      body: `Your promotion "${saved.name}" has been approved and is now active`,
      type: NotificationType.PROMOTION_APPROVED,
    });

    this.audit.info({
      action: 'admin.promo.approve',
      outcome: 'success',
      actorId,
      resourceType: 'promotion',
      resourceId: saved.id,
      meta: { shopId: saved.shopId },
    });

    return {
      message: 'Promotion approved successfully',
      data: this.toView(saved),
    };
  }

  async reject(actorId: string, promotionId: string, reason: string) {
    const promo = await this.findOrFail(promotionId);
    if (promo.status !== PromotionStatus.PENDING) {
      throw new PromoNotPendingException();
    }

    promo.status = PromotionStatus.REJECTED;
    promo.rejectionReason = reason.trim();
    const saved = await this.promotionsRepo.save(promo);

    await this.notifySeller(saved, {
      title: 'Promotion rejected',
      body: `Your promotion "${saved.name}" was rejected: ${saved.rejectionReason}`,
      type: NotificationType.PROMOTION_REJECTED,
    });

    this.audit.info({
      action: 'admin.promo.reject',
      outcome: 'success',
      actorId,
      resourceType: 'promotion',
      resourceId: saved.id,
      meta: { shopId: saved.shopId, reason: saved.rejectionReason },
    });

    return {
      message: 'Promotion rejected successfully',
      data: this.toView(saved),
    };
  }

  async expireDuePromotions(now = new Date()): Promise<number> {
    const expired = await this.promotionsRepo.findExpiredActive(
      now,
      PROMO_EXPIRY_BATCH_SIZE,
    );
    if (expired.length === 0) return 0;
    return this.promotionsRepo.markExpired(expired.map((p) => p.id));
  }

  toView(promo: Promotion) {
    return {
      id: promo.id,
      shopId: promo.shopId,
      createdByUserId: promo.createdByUserId,
      name: promo.name,
      type: promo.type,
      discountValue: promo.discountValue,
      code: promo.code,
      budget: promo.budget,
      startAt: promo.startAt.toISOString(),
      endAt: promo.endAt.toISOString(),
      scopeType: promo.scopeType,
      skus: promo.skus ?? [],
      categoryIds: promo.categoryIds ?? [],
      status: promo.status,
      rejectionReason: promo.rejectionReason,
      createdAt: promo.createdAt.toISOString(),
      updatedAt: promo.updatedAt.toISOString(),
    };
  }

  private async applyUpdate(
    promo: Promotion,
    dto: UpdatePromotionDto,
    opts: {
      forceScope?: PromotionScope;
      allowPlatformScope?: boolean;
      validateSkusAsSellerShopId?: string;
      validateSkusAsAdmin?: boolean;
    },
  ): Promise<void> {
    if (dto.name !== undefined) promo.name = dto.name.trim();
    if (dto.budget !== undefined) promo.budget = dto.budget;

    const nextType = dto.type ?? promo.type;
    const { discountValue, code } = await this.resolveTypeFields(
      {
        type: nextType,
        discountValue:
          dto.discountValue !== undefined
            ? dto.discountValue
            : promo.discountValue,
        code: dto.code !== undefined ? dto.code : (promo.code ?? undefined),
      },
      promo.id,
    );
    promo.type = nextType;
    promo.discountValue = discountValue;
    promo.code = code;

    const startAt = dto.startAt ? new Date(dto.startAt) : promo.startAt;
    const endAt = dto.endAt ? new Date(dto.endAt) : promo.endAt;
    this.assertWindow(startAt.toISOString(), endAt.toISOString());
    promo.startAt = startAt;
    promo.endAt = endAt;

    const nextScope =
      opts.forceScope ??
      dto.scopeType ??
      promo.scopeType;

    if (
      !opts.allowPlatformScope &&
      nextScope === PromotionScope.PLATFORM
    ) {
      throw new PromoInvalidScopeException(
        'Seller promotions cannot use PLATFORM scope',
      );
    }

    const skus =
      dto.skus !== undefined
        ? this.normalizeSkus(dto.skus)
        : [...(promo.skus ?? [])];
    const categoryIds =
      dto.categoryIds !== undefined
        ? this.normalizeCategoryIds(dto.categoryIds)
        : [...(promo.categoryIds ?? [])];

    if (nextScope === PromotionScope.PLATFORM) {
      promo.scopeType = PromotionScope.PLATFORM;
      promo.skus = [];
      promo.categoryIds = [];
      return;
    }

    if (skus.length === 0 && categoryIds.length === 0) {
      throw new PromoInvalidScopeException();
    }

    if (opts.validateSkusAsSellerShopId) {
      await this.assertSellerSkus(opts.validateSkusAsSellerShopId, skus);
    } else if (opts.validateSkusAsAdmin) {
      await this.assertAdminSkusExist(skus);
    }
    await this.assertCategoriesExist(categoryIds);

    promo.scopeType = PromotionScope.TARGETED;
    promo.skus = skus;
    promo.categoryIds = categoryIds;
  }

  /**
   * Normalize discountValue + code per promotion type.
   * VOUCHER → code required (unique); FREE_SHIP → discount 0, no code;
   * PERCENT/FIXED → discount required, no code.
   */
  private async resolveTypeFields(
    input: {
      type: PromotionType;
      discountValue?: string;
      code?: string;
    },
    excludePromoId?: string,
  ): Promise<{ discountValue: string; code: string | null }> {
    if (input.type === PromotionType.FREE_SHIP) {
      return { discountValue: '0', code: null };
    }

    if (input.type === PromotionType.VOUCHER) {
      const normalized = this.normalizeCode(input.code);
      if (!normalized) {
        throw new PromoCodeRequiredException();
      }
      await this.assertCodeAvailable(normalized, excludePromoId);
      if (input.discountValue === undefined || input.discountValue === '') {
        throw new PromoDiscountRequiredException(
          'discountValue is required for VOUCHER (fixed amount off)',
        );
      }
      const parsed = parseStrictDecimalString(input.discountValue, {
        allowZero: false,
        allowNegative: false,
        maxDecimals: 2,
        wholeOnly: true,
        maxValue: '9999999999.99',
      });
      if (!parsed.ok) {
        throw new PromoDiscountRequiredException(parsed.message);
      }
      return { discountValue: parsed.canonical, code: normalized };
    }

    // PERCENT | FIXED
    if (input.discountValue === undefined || input.discountValue === '') {
      throw new PromoDiscountRequiredException();
    }
    const parsed = parseStrictDecimalString(input.discountValue, {
      allowZero: false,
      allowNegative: false,
      maxDecimals: 2,
      wholeOnly: input.type !== PromotionType.PERCENT,
      maxValue: input.type === PromotionType.PERCENT ? '100' : '9999999999.99',
    });
    if (!parsed.ok) {
      throw new PromoDiscountRequiredException(parsed.message);
    }
    return { discountValue: parsed.canonical, code: null };
  }

  private normalizeCode(code?: string | null): string | null {
    if (!code?.trim()) return null;
    return code.trim().toUpperCase();
  }

  private async assertCodeAvailable(
    code: string,
    excludePromoId?: string,
  ): Promise<void> {
    const existing = await this.promotionsRepo.findByCode(code);
    if (existing && existing.id !== excludePromoId) {
      throw new PromoCodeTakenException();
    }
  }

  private async requireApprovedShop(ownerId: string) {
    const shop = await this.shopsRepo.findByOwnerId(ownerId);
    if (!shop) {
      throw new ShopNotFoundException();
    }
    if (shop.status !== ShopStatus.APPROVED || shop.isSuspended) {
      throw new ShopNotApprovedException();
    }
    return shop;
  }

  private async findOrFail(id: string): Promise<Promotion> {
    const promo = await this.promotionsRepo.findById(id);
    if (!promo) {
      throw new PromoNotFoundException();
    }
    return promo;
  }

  private async assertSellerSkus(shopId: string, skus: string[]) {
    if (skus.length === 0) return;
    const found = await this.variantRepo.findByShopAndSkus(shopId, skus);
    if (found.length !== skus.length) {
      throw new PromoInvalidSkuException('SKU không hợp lệ');
    }
  }

  private async assertAdminSkusExist(skus: string[]) {
    if (skus.length === 0) return;
    const found = await this.variantRepo.findBySkus(skus);
    const foundSet = new Set(found.map((v) => v.sku));
    const missing = skus.filter((s) => !foundSet.has(s));
    if (missing.length > 0) {
      throw new PromoInvalidSkuException(
        `Unknown SKUs: ${missing.slice(0, 5).join(', ')}`,
      );
    }
  }

  private async assertCategoriesExist(categoryIds: string[]) {
    if (categoryIds.length === 0) return;
    const found = await this.categoriesRepo.findByIds(categoryIds);
    if (found.length !== categoryIds.length) {
      throw new CategoryNotFoundException();
    }
  }

  private assertWindow(startAt: string, endAt: string) {
    const start = new Date(startAt);
    const end = new Date(endAt);
    if (!(start.getTime() < end.getTime())) {
      throw new PromoInvalidWindowException();
    }
  }

  private normalizeSkus(skus?: string[]): string[] {
    if (!skus?.length) return [];
    return [...new Set(skus.map((s) => s.trim()).filter(Boolean))];
  }

  private normalizeCategoryIds(ids?: string[]): string[] {
    if (!ids?.length) return [];
    return [...new Set(ids.map((s) => s.trim()).filter(Boolean))];
  }

  private assertAdminManagePromo(actor: AuthUser): void {
    if (
      resolvePermissionScope(actor.roles, Permission.MANAGE_PROMO) !==
      PermissionScope.ALL
    ) {
      throw new ForbiddenActionException();
    }
  }

  private async notifySeller(
    promo: Promotion,
    content: { title: string; body: string; type: NotificationType },
  ) {
    if (!promo.shopId) return;
    const shop = await this.shopsRepo.findById(promo.shopId);
    if (!shop) return;
    await this.notificationCenter.dispatch({
      type: content.type,
      meta: { promotionId: promo.id, shopId: promo.shopId },
      context: {
        shopId: promo.shopId,
        title: content.title,
        body: content.body,
      },
    });
  }
}
