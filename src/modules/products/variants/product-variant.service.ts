import { Injectable } from '@nestjs/common';
import { UserRole } from '../../../common/constants/user-role';
import { VariantSkuTakenException } from '../../../common/errors/domain.exceptions';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { VariantRepository } from '../../inventory/variant.repository';
import { WarehouseInventoryRepository } from '../../inventory/warehouse-inventory.repository';
import { ProductAccessService } from '../shared/product-access.service';
import { toPriceString, toVariantView } from '../shared/product.mapper';
import { resubmitIfRejected } from '../catalog/product-resubmit';
import { ProductsRepository } from '../catalog/products.repository';

export interface AddProductVariantInput {
  sku: string;
  sellingPrice: number | string;
  options?: Record<string, string>;
}

export interface UpdateProductVariantInput {
  sellingPrice?: number | string;
  options?: Record<string, string> | null;
}

@Injectable()
export class ProductVariantService {
  constructor(
    private readonly access: ProductAccessService,
    private readonly productsRepository: ProductsRepository,
    private readonly variantRepository: VariantRepository,
    private readonly warehouseInvRepo: WarehouseInventoryRepository,
    private readonly audit: AuditLogger,
  ) {}

  async add(
    ownerId: string,
    ownerRoles: UserRole[],
    productId: string,
    input: AddProductVariantInput,
  ) {
    const shop = await this.access.assertEligibleShop(ownerId, ownerRoles);
    const product = await this.access.findOwnedProductOrFail(shop.id, productId);
    const sku = this.normalizeSku(input.sku);
    await this.assertSkuAvailable(shop.id, sku);

    const variant = await this.variantRepository.insert({
      shopId: shop.id,
      productId: product.id,
      sku,
      sellingPrice: toPriceString(input.sellingPrice),
      options: input.options ?? null,
      images: [],
    });

    this.audit.info({
      action: 'product.variant.create',
      outcome: 'success',
      actorId: ownerId,
      resourceType: 'variant',
      resourceId: variant.id,
      meta: { productId: product.id, sku },
    });

    return {
      message: 'Variant added successfully',
      data: toVariantView(variant),
    };
  }

  async update(
    ownerId: string,
    ownerRoles: UserRole[],
    productId: string,
    variantId: string,
    input: UpdateProductVariantInput,
  ) {
    const shop = await this.access.assertEligibleShop(ownerId, ownerRoles);
    const product = await this.access.findOwnedProductOrFail(shop.id, productId);
    const variant = await this.access.findOwnedVariantOrFail(
      shop.id,
      productId,
      variantId,
    );

    let priceChanged = false;
    if (input.sellingPrice !== undefined) {
      const nextPrice = toPriceString(input.sellingPrice);
      if (variant.sellingPrice !== nextPrice) {
        variant.sellingPrice = nextPrice;
        priceChanged = true;
      }
    }
    if (input.options !== undefined) {
      variant.options = input.options;
    }
    const saved = await this.variantRepository.save(variant);

    if (resubmitIfRejected(product, priceChanged)) {
      await this.productsRepository.save(product);
    }

    return {
      message: 'Variant updated successfully',
      data: toVariantView(saved, await this.warehouseInvRepo.sumByVariant(saved.id)),
    };
  }

  private async assertSkuAvailable(shopId: string, sku: string): Promise<void> {
    const existing = await this.variantRepository.findByShopAndSku(shopId, sku);
    if (existing) throw new VariantSkuTakenException();
  }

  private normalizeSku(sku: string): string {
    const trimmed = sku.trim();
    if (!trimmed) throw new VariantSkuTakenException();
    return trimmed;
  }
}
