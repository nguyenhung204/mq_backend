import { Injectable } from '@nestjs/common';
import { ProductStatus } from '../../common/constants/product-status';
import { UserRole } from '../../common/constants/user-role';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { VariantRepository } from '../inventory/variant.repository';
import { ProductAccessService } from './product-access.service';
import { ProductImageService } from './product-image.service';
import { sameJson, toProductView, toVariantView } from './product.mapper';
import { ProductsRepository } from './products.repository';

/**
 * Persists product/variant gallery URLs after MinIO upload (avatar-style flow).
 */
@Injectable()
export class ProductGalleryService {
  constructor(
    private readonly access: ProductAccessService,
    private readonly productsRepository: ProductsRepository,
    private readonly variantRepository: VariantRepository,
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
    const product = await this.access.findOwnedProductOrFail(shop.id, productId);
    const urls = await this.productImageService.uploadMany(shop.id, files);

    const previous = [...product.images];
    product.images = [...product.images, ...urls];
    let saved = await this.productsRepository.save(product);

    if (
      saved.status === ProductStatus.REJECTED &&
      !sameJson(previous, saved.images)
    ) {
      saved.status = ProductStatus.PENDING;
      saved.rejectionReason = null;
      saved = await this.productsRepository.save(saved);
    }

    this.audit.info({
      action: 'product.images.upload',
      outcome: 'success',
      actorId: ownerId,
      resourceType: 'product',
      resourceId: product.id,
      meta: { count: urls.length },
    });

    const variants = await this.variantRepository.findByProductId(saved.id);
    return {
      message: 'Product images uploaded successfully',
      data: toProductView(saved, variants),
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
    return {
      message: 'Product images removed successfully',
      data: toProductView(saved, variants),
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
      data: toVariantView(saved),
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
      data: toVariantView(saved),
    };
  }
}
