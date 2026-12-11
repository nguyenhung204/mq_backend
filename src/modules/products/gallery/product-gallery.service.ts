import { Injectable } from '@nestjs/common';
import { UserRole } from '../../../common/constants/user-role';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { VariantRepository } from '../../inventory/variant.repository';
import { WarehouseInventoryRepository } from '../../inventory/warehouse-inventory.repository';
import { ProductAccessService } from '../shared/product-access.service';
import { ProductImageService } from './product-image.service';
import { sameJson, toProductView, toVariantView } from '../shared/product.mapper';
import { resubmitIfRejected } from '../catalog/product-resubmit';
import { ProductsRepository } from '../catalog/products.repository';

/**
 * Persists product/variant gallery URLs after MinIO upload (avatar-style flow).
 */
@Injectable()
export class ProductGalleryService {
  constructor(
    private readonly access: ProductAccessService,
    private readonly productsRepository: ProductsRepository,
    private readonly variantRepository: VariantRepository,
    private readonly warehouseInvRepo: WarehouseInventoryRepository,
    private readonly productImageService: ProductImageService,
    private readonly audit: AuditLogger,
  ) {}

  async uploadProductImages(
    ownerId: string,
    ownerRoles: UserRole[],
    productId: string,
    files: Express.Multer.File[] | undefined,
  ) {
    const shop = await this.access.assertEligibleShop(ownerId, ownerRoles);
    await this.access.findOwnedProductOrFail(shop.id, productId);
    const urls = await this.productImageService.uploadMany(shop.id, files);
    // read again: saving the row from before a slow upload would undo changes made meanwhile (e.g. by an admin)
    const product = await this.access.findOwnedProductOrFail(shop.id, productId);

    const previous = [...product.images];
    product.images = [...product.images, ...urls];
    resubmitIfRejected(product, !sameJson(previous, product.images));
    const saved = await this.productsRepository.save(product);

    this.audit.info({
      action: 'product.images.upload',
      outcome: 'success',
      actorId: ownerId,
      resourceType: 'product',
      resourceId: product.id,
      meta: { count: urls.length },
    });

    const variants = await this.variantRepository.findByProductId(saved.id);
    const variantIds = variants.map((v) => v.id);
    const [stockMap, variantStockMap] = await Promise.all([
      this.productsRepository.sumStockByProductIds([saved.id]),
      this.warehouseInvRepo.sumByVariantIds(variantIds),
    ]);
    return {
      message: 'Product images uploaded successfully',
      data: toProductView(saved, variants, stockMap.get(saved.id) ?? 0, variantStockMap),
    };
  }

  async removeProductImages(
    ownerId: string,
    ownerRoles: UserRole[],
    productId: string,
    urls: string[],
  ) {
    const shop = await this.access.assertEligibleShop(ownerId, ownerRoles);
    const product = await this.access.findOwnedProductOrFail(shop.id, productId);
    const removeSet = new Set(urls);
    const next = product.images.filter((u) => !removeSet.has(u));
    const removed = product.images.filter((u) => removeSet.has(u));

    product.images = next;
    const saved = await this.productsRepository.save(product);
    await this.productImageService.deleteAll(removed);

    const variants = await this.variantRepository.findByProductId(saved.id);
    const variantIds2 = variants.map((v) => v.id);
    const [stockMap2, variantStockMap2] = await Promise.all([
      this.productsRepository.sumStockByProductIds([saved.id]),
      this.warehouseInvRepo.sumByVariantIds(variantIds2),
    ]);
    return {
      message: 'Product images removed successfully',
      data: toProductView(saved, variants, stockMap2.get(saved.id) ?? 0, variantStockMap2),
    };
  }

  async uploadVariantImages(
    ownerId: string,
    ownerRoles: UserRole[],
    productId: string,
    variantId: string,
    files: Express.Multer.File[] | undefined,
  ) {
    const shop = await this.access.assertEligibleShop(ownerId, ownerRoles);
    await this.access.findOwnedProductOrFail(shop.id, productId);
    const variant = await this.access.findOwnedVariantOrFail(
      shop.id,
      productId,
      variantId,
    );
    const urls = await this.productImageService.uploadMany(shop.id, files);
    variant.images = [...variant.images, ...urls];
    const saved = await this.variantRepository.save(variant);

    this.audit.info({
      action: 'product.variant.images.upload',
      outcome: 'success',
      actorId: ownerId,
      resourceType: 'variant',
      resourceId: saved.id,
      meta: { productId, count: urls.length },
    });

    return {
      message: 'Variant images uploaded successfully',
      data: toVariantView(saved, await this.warehouseInvRepo.sumByVariant(saved.id)),
    };
  }

  async removeVariantImages(
    ownerId: string,
    ownerRoles: UserRole[],
    productId: string,
    variantId: string,
    urls: string[],
  ) {
    const shop = await this.access.assertEligibleShop(ownerId, ownerRoles);
    await this.access.findOwnedProductOrFail(shop.id, productId);
    const variant = await this.access.findOwnedVariantOrFail(
      shop.id,
      productId,
      variantId,
    );
    const removeSet = new Set(urls);
    const next = variant.images.filter((u) => !removeSet.has(u));
    const removed = variant.images.filter((u) => removeSet.has(u));
    variant.images = next;
    const saved = await this.variantRepository.save(variant);
    await this.productImageService.deleteAll(removed);

    return {
      message: 'Variant images removed successfully',
      data: toVariantView(saved, await this.warehouseInvRepo.sumByVariant(saved.id)),
    };
  }
}
