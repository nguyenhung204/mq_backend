import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ProductStatus } from '../../../common/constants/product-status';
import { UserRole } from '../../../common/constants/user-role';
import {
  ProductNotHiddenException,
  VariantSkuTakenException,
} from '../../../common/errors/domain.exceptions';
import { toPaginatedData } from '../../../common/pagination';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { Variant } from '../../inventory/entities/variant.entity';
import { VariantRepository } from '../../inventory/variant.repository';
import { WarehouseInventoryRepository } from '../../inventory/warehouse-inventory.repository';
import { CategoriesService } from '../categories/categories.service';
import { Product } from '../entities/product.entity';
import { ProductAccessService } from '../shared/product-access.service';
import {
  groupVariantsByProductId,
  sameJson,
  toPriceString,
  toProductView,
} from '../shared/product.mapper';
import { resubmitIfRejected } from './product-resubmit';
import {
  ListProductsFilter,
  ProductsRepository,
} from './products.repository';

const SENSITIVE_FIELDS = [
  'title',
  'description',
  'categoryId',
  'attributes',
] as const;

export interface CreateProductVariantInput {
  sku: string;
  sellingPrice: number;
  options?: Record<string, string>;
}

export interface CreateProductInput {
  title: string;
  description: string;
  categoryId: string;
  attributes?: Record<string, unknown>;
  variants: CreateProductVariantInput[];
  countryCodes?: string[];
}

export interface UpdateProductInput {
  title?: string;
  description?: string;
  categoryId?: string;
  attributes?: Record<string, unknown> | null;
  countryCodes?: string[];
}

/** Product lifecycle: create / read / update / hide — not variants or images. */
@Injectable()
export class ProductsService {
  constructor(
    private readonly access: ProductAccessService,
    private readonly productsRepository: ProductsRepository,
    private readonly variantRepository: VariantRepository,
    private readonly warehouseInvRepo: WarehouseInventoryRepository,
    private readonly categoriesService: CategoriesService,
    private readonly audit: AuditLogger,
    private readonly dataSource: DataSource,
  ) {}

  async create(
    ownerId: string,
    ownerRoles: UserRole[],
    input: CreateProductInput,
  ) {
    const shop = await this.access.assertEligibleShop(ownerId, ownerRoles);
    await this.categoriesService.assertCategoryExists(input.categoryId);

    const normalizedVariants = input.variants.map((v) => ({
      sku: this.normalizeSku(v.sku),
      sellingPrice: toPriceString(v.sellingPrice),
      options: v.options ?? null,
    }));
    this.assertUniqueSkus(normalizedVariants.map((v) => v.sku));

    for (const v of normalizedVariants) {
      await this.assertSkuAvailable(shop.id, v.sku);
    }

    const { product, variants } = await this.dataSource.transaction(
      async (manager) => {
        const created = await this.productsRepository.insert(
          {
            shopId: shop.id,
            title: input.title,
            description: input.description,
            categoryId: input.categoryId,
            images: [],
            attributes: input.attributes ?? null,
            countryCodes: input.countryCodes,
          },
          manager,
        );

        const createdVariants: Variant[] = [];
        for (const v of normalizedVariants) {
          createdVariants.push(
            await this.variantRepository.insert(
              {
                shopId: shop.id,
                productId: created.id,
                sku: v.sku,
                sellingPrice: v.sellingPrice,
                options: v.options,
                images: [],
              },
              manager,
            ),
          );
        }

        return { product: created, variants: createdVariants };
      },
    );

    this.audit.info({
      action: 'product.create',
      outcome: 'success',
      actorId: ownerId,
      resourceType: 'product',
      resourceId: product.id,
      meta: {
        shopId: shop.id,
        status: product.status,
        variantCount: variants.length,
      },
    });

    return {
      message: 'Product created successfully',
      data: toProductView(product, variants),
    };
  }

  async listOwn(
    ownerId: string,
    ownerRoles: UserRole[],
    filter: Omit<ListProductsFilter, 'shopId'> & { shopId?: string },
  ) {
    const shop = await this.access.assertEligibleShop(ownerId, ownerRoles, filter.shopId);
    const result = await this.productsRepository.list({
      ...filter,
      shopId: shop.id,
    });

    const productIds = result.items.map((p) => p.id);
    const [variants, stockMap] = await Promise.all([
      this.variantRepository.findByProductIds(productIds),
      this.productsRepository.sumStockByProductIds(productIds),
    ]);
    const byProduct = groupVariantsByProductId(variants);
    const allVariantIds = variants.map((v) => v.id);
    const variantStockMap = await this.warehouseInvRepo.sumByVariantIds(allVariantIds);

    return {
      message: 'Products retrieved successfully',
      data: toPaginatedData(
        result.items.map((item) =>
          toProductView(
            item,
            byProduct.get(item.id) ?? [],
            stockMap.get(item.id) ?? 0,
            variantStockMap,
          ),
        ),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async getOwn(ownerId: string, ownerRoles: UserRole[], productId: string) {
    const shop = await this.access.assertEligibleShop(ownerId, ownerRoles);
    const product = await this.access.findOwnedProductOrFail(
      shop.id,
      productId,
    );
    return {
      message: 'Product retrieved successfully',
      data: await this.toProductViewAsync(product),
    };
  }

  async update(
    ownerId: string,
    ownerRoles: UserRole[],
    productId: string,
    input: UpdateProductInput,
  ) {
    const shop = await this.access.assertEligibleShop(ownerId, ownerRoles);
    const product = await this.access.findOwnedProductOrFail(
      shop.id,
      productId,
    );

    if (input.categoryId !== undefined) {
      await this.categoriesService.assertCategoryExists(input.categoryId);
    }

    // countryCodes update — non-sensitive, doesn't trigger re-review
    if (input.countryCodes !== undefined) {
      product.countryCodes = input.countryCodes;
    }

    const sensitiveChanged = this.applySensitiveUpdate(product, input);
    resubmitIfRejected(product, sensitiveChanged);

    const saved = await this.productsRepository.save(product);
    const variants = await this.variantRepository.findByProductId(saved.id);

    this.audit.info({
      action: 'product.update',
      outcome: 'success',
      actorId: ownerId,
      resourceType: 'product',
      resourceId: saved.id,
      meta: {
        shopId: shop.id,
        status: saved.status,
        sensitiveChanged,
      },
    });

    return {
      message: 'Product updated successfully',
      data: await this.toProductViewAsync(saved),
    };
  }

  async hide(ownerId: string, ownerRoles: UserRole[], productId: string) {
    const shop = await this.access.assertEligibleShop(ownerId, ownerRoles);
    const product = await this.access.findOwnedProductOrFail(
      shop.id,
      productId,
    );

    product.status = ProductStatus.HIDDEN;
    const saved = await this.productsRepository.save(product);
    const variants = await this.variantRepository.findByProductId(saved.id);

    this.audit.info({
      action: 'product.hide',
      outcome: 'success',
      actorId: ownerId,
      resourceType: 'product',
      resourceId: saved.id,
      meta: { shopId: shop.id },
    });

    return {
      message: 'Product hidden successfully',
      data: await this.toProductViewAsync(saved),
    };
  }

  async unhide(ownerId: string, ownerRoles: UserRole[], productId: string) {
    const shop = await this.access.assertEligibleShop(ownerId, ownerRoles);
    const product = await this.access.findOwnedProductOrFail(
      shop.id,
      productId,
    );

    if (product.status !== ProductStatus.HIDDEN) {
      throw new ProductNotHiddenException();
    }

    product.status = ProductStatus.PENDING;
    product.rejectionReason = null;
    const saved = await this.productsRepository.save(product);
    const variants = await this.variantRepository.findByProductId(saved.id);

    this.audit.info({
      action: 'product.unhide',
      outcome: 'success',
      actorId: ownerId,
      resourceType: 'product',
      resourceId: saved.id,
      meta: { shopId: shop.id, status: saved.status },
    });

    return {
      message: 'Product unhidden and submitted for review',
      data: await this.toProductViewAsync(saved),
    };
  }

  async toProductViewAsync(product: Product) {
    const variants = await this.variantRepository.findByProductId(product.id);
    const variantIds = variants.map((v) => v.id);
    const [stockByProduct, stockByVariant] = await Promise.all([
      this.productsRepository.sumStockByProductIds([product.id]),
      this.warehouseInvRepo.sumByVariantIds(variantIds),
    ]);
    const stock = stockByProduct.get(product.id) ?? 0;
    return toProductView(product, variants, stock, stockByVariant);
  }

  private applySensitiveUpdate(
    product: Product,
    input: UpdateProductInput,
  ): boolean {
    let sensitiveChanged = false;

    for (const field of SENSITIVE_FIELDS) {
      if (field === 'attributes') {
        if (input.attributes === undefined) continue;
        if (!sameJson(product.attributes, input.attributes)) {
          product.attributes = input.attributes;
          sensitiveChanged = true;
        }
        continue;
      }

      if (input[field] === undefined) continue;
      if (product[field] !== input[field]) {
        product[field] = input[field] as never;
        sensitiveChanged = true;
      }
    }

    return sensitiveChanged;
  }

  private async assertSkuAvailable(shopId: string, sku: string): Promise<void> {
    const existing = await this.variantRepository.findByShopAndSku(shopId, sku);
    if (existing) throw new VariantSkuTakenException();
  }

  private assertUniqueSkus(skus: string[]): void {
    const seen = new Set<string>();
    for (const sku of skus) {
      const key = sku.toLowerCase();
      if (seen.has(key)) throw new VariantSkuTakenException();
      seen.add(key);
    }
  }

  private normalizeSku(sku: string): string {
    const trimmed = sku.trim();
    if (!trimmed) throw new VariantSkuTakenException();
    return trimmed;
  }
}
