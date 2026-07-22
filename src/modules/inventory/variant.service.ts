import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Permission } from '../../common/constants/permissions';
import { ShopStatus } from '../../common/constants/shop-status';
import { UserRole } from '../../common/constants/user-role';
import {
  ProductNotFoundException,
  ShopNotEligibleException,
  VariantSkuTakenException,
} from '../../common/errors/domain.exceptions';
import { PaginationInput, toPaginatedData } from '../../common/pagination';
import { RbacService } from '../../common/rbac/rbac.service';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { Product } from '../products/entities/product.entity';
import { ShopsRepository } from '../shops/shops.repository';
import { Variant } from './entities/variant.entity';
import { VariantRepository } from './variant.repository';

export interface CreateVariantInput {
  productId: string;
  sku: string;
  sellingPrice: number;
  options?: Record<string, string>;
  costPrice?: number | null;
  isEnrollmentPackage?: boolean;
}

export interface ListVariantsInput extends PaginationInput {
  q?: string;
  productId?: string;
}

@Injectable()
export class VariantService {
  constructor(
    private readonly variantRepo: VariantRepository,
    @InjectRepository(Product)
    private readonly productsOrm: Repository<Product>,
    private readonly shopsRepository: ShopsRepository,
    private readonly rbac: RbacService,
    private readonly audit: AuditLogger,
  ) {}

  async create(
    actorId: string,
    actorRoles: UserRole[],
    input: CreateVariantInput,
  ) {
    const shop = await this.assertEligibleShop(actorId, actorRoles);
    const product = await this.productsOrm.findOne({
      where: { id: input.productId },
    });
    if (!product || product.shopId !== shop.id) {
      throw new ProductNotFoundException();
    }

    const sku = input.sku.trim();
    const existing = await this.variantRepo.findByShopAndSku(shop.id, sku);
    if (existing) throw new VariantSkuTakenException();

    const variant = await this.variantRepo.insert({
      shopId: shop.id,
      productId: product.id,
      sku,
      sellingPrice: Number(input.sellingPrice).toFixed(2),
      availableStock: 0,
      options: input.options ?? null,
      images: [],
      costPrice: input.costPrice != null ? String(input.costPrice) : null,
      isEnrollmentPackage: input.isEnrollmentPackage ?? false,
    });

    this.audit.info({
      action: 'inventory.variant.create',
      outcome: 'success',
      actorId,
      resourceType: 'variant',
      resourceId: variant.id,
      meta: { shopId: shop.id, productId: product.id, sku: variant.sku },
    });

    return {
      message: 'Variant created successfully',
      data: this.toView(variant),
    };
  }

  async list(
    actorId: string,
    actorRoles: UserRole[],
    input: ListVariantsInput,
  ) {
    const shop = await this.assertEligibleShop(actorId, actorRoles);
    const result = await this.variantRepo.list({
      shopId: shop.id,
      productId: input.productId,
      q: input.q,
      page: input.page,
      pageSize: input.pageSize,
    });

    return {
      message: 'Variants retrieved successfully',
      data: toPaginatedData(
        result.items.map((v) => this.toView(v)),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  toView(v: Variant) {
    return {
      id: v.id,
      shopId: v.shopId,
      productId: v.productId,
      sku: v.sku,
      sellingPrice: Number(v.sellingPrice),
      availableStock: v.availableStock,
      options: v.options,
      images: v.images ?? [],
      costPrice: v.costPrice != null ? Number(v.costPrice) : null,
      isEnrollmentPackage: v.isEnrollmentPackage,
      createdAt: v.createdAt,
      updatedAt: v.updatedAt,
    };
  }

  private async assertEligibleShop(actorId: string, actorRoles: UserRole[]) {
    const allowed =
      this.rbac.can(actorRoles, Permission.ADD_INVENTORY) ||
      this.rbac.can(actorRoles, Permission.VIEW_INVENTORY);
    if (!allowed) throw new ShopNotEligibleException('No inventory access');

    const shop = await this.shopsRepository.findByOwnerId(actorId);
    if (!shop || shop.status !== ShopStatus.APPROVED || shop.isSuspended) {
      throw new ShopNotEligibleException();
    }
    return shop;
  }
}
