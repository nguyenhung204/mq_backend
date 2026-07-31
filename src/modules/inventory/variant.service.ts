import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Permission } from '../../common/constants/permissions';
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
import { ShopsService } from '../shops/shops.service';
import { Variant } from './entities/variant.entity';
import { VariantRepository } from './variant.repository';
import { WarehouseInventoryRepository } from './warehouse-inventory.repository';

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
    private readonly warehouseInvRepo: WarehouseInventoryRepository,
    @InjectRepository(Product)
    private readonly productsOrm: Repository<Product>,
    private readonly shopsService: ShopsService,
    private readonly rbac: RbacService,
    private readonly audit: AuditLogger,
  ) {}

  async create(
    actorId: string,
    actorRoles: UserRole[],
    input: CreateVariantInput & { shopId?: string },
  ) {
    const shop = await this.shopsService.resolveShopForInventory(
      actorId,
      actorRoles,
      input.shopId,
    );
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
    input: ListVariantsInput & { shopId?: string },
  ) {
    const shop = await this.shopsService.resolveShopForInventory(
      actorId,
      actorRoles,
      input.shopId,
    );
    const result = await this.variantRepo.list({
      shopId: shop.id,
      productId: input.productId,
      q: input.q,
      page: input.page,
      pageSize: input.pageSize,
    });

    // Fetch aggregated stock from warehouse_inventories
    const variantIds = result.items.map((v) => v.id);
    const stockMap = await this.warehouseInvRepo.sumByVariantIds(variantIds);

    return {
      message: 'Variants retrieved successfully',
      data: toPaginatedData(
        result.items.map((v) => this.toView(v, stockMap.get(v.id))),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  toView(v: Variant, stock?: { available: number; reserved: number }) {
    return {
      id: v.id,
      shopId: v.shopId,
      productId: v.productId,
      sku: v.sku,
      sellingPrice: Number(v.sellingPrice),
      availableStock: stock?.available ?? 0,
      reservedStock: stock?.reserved ?? 0,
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

    return this.shopsService.resolveShopForInventoryActor(actorId);
  }
}
