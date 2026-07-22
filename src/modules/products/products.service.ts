import { Injectable } from '@nestjs/common';
import { ProductStatus } from '../../common/constants/product-status';
import { ShopStatus } from '../../common/constants/shop-status';
import { UserRole } from '../../common/constants/user-role';
import {
  ProductNotFoundException,
  ProductNotHiddenException,
  ProductSkuTakenException,
  ShopNotEligibleException,
} from '../../common/errors/domain.exceptions';
import { toPaginatedData } from '../../common/pagination';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { Shop } from '../shops/entities/shop.entity';
import { ShopsRepository } from '../shops/shops.repository';
import { CategoriesService } from './categories.service';
import { Product } from './entities/product.entity';
import { ProductImageService } from './product-image.service';
import {
  ListProductsFilter,
  ProductsRepository,
} from './products.repository';

const SENSITIVE_FIELDS = [
  'title',
  'description',
  'categoryId',
  'price',
  'images',
  'attributes',
  'sku',
] as const;

export interface CreateProductInput {
  title: string;
  description: string;
  categoryId: string;
  price: number;
  stock?: number;
  images: string[];
  attributes?: Record<string, unknown>;
  sku?: string;
}

export interface UpdateProductInput {
  title?: string;
  description?: string;
  categoryId?: string;
  price?: number;
  stock?: number;
  images?: string[];
  attributes?: Record<string, unknown> | null;
  sku?: string | null;
}

@Injectable()
export class ProductsService {
  constructor(
    private readonly productsRepository: ProductsRepository,
    private readonly shopsRepository: ShopsRepository,
    private readonly categoriesService: CategoriesService,
    private readonly productImageService: ProductImageService,
    private readonly audit: AuditLogger,
  ) {}

  async create(
    ownerId: string,
    ownerRoles: UserRole[],
    input: CreateProductInput,
  ) {
    const shop = await this.assertEligibleShop(ownerId, ownerRoles);
    await this.categoriesService.assertCategoryExists(input.categoryId);

    const sku = this.normalizeSku(input.sku);
    if (sku) {
      await this.assertSkuAvailable(shop.id, sku);
    }

    const product = await this.productsRepository.insert({
      shopId: shop.id,
      title: input.title,
      description: input.description,
      categoryId: input.categoryId,
      price: this.toPriceString(input.price),
      stock: input.stock ?? 0,
      sku,
      images: input.images,
      attributes: input.attributes ?? null,
    });

    this.audit.info({
      action: 'product.create',
      outcome: 'success',
      actorId: ownerId,
      resourceType: 'product',
      resourceId: product.id,
      meta: { shopId: shop.id, status: product.status },
    });

    return {
      message: 'Product created successfully',
      data: this.toProductView(product),
    };
  }

  async uploadImages(
    ownerId: string,
    ownerRoles: UserRole[],
    files: Express.Multer.File[] | undefined,
  ) {
    const shop = await this.assertEligibleShop(ownerId, ownerRoles);
    const urls = await this.productImageService.uploadMany(shop.id, files);

    this.audit.info({
      action: 'product.images.upload',
      outcome: 'success',
      actorId: ownerId,
      resourceType: 'shop',
      resourceId: shop.id,
      meta: { count: urls.length },
    });

    return {
      message: 'Product images uploaded successfully',
      data: { urls },
    };
  }

  async listOwn(
    ownerId: string,
    ownerRoles: UserRole[],
    filter: Omit<ListProductsFilter, 'shopId'>,
  ) {
    const shop = await this.assertEligibleShop(ownerId, ownerRoles);
    const result = await this.productsRepository.list({
      ...filter,
      shopId: shop.id,
    });

    return {
      message: 'Products retrieved successfully',
      data: toPaginatedData(
        result.items.map((item) => this.toProductView(item)),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async getOwn(
    ownerId: string,
    ownerRoles: UserRole[],
    productId: string,
  ) {
    const shop = await this.assertEligibleShop(ownerId, ownerRoles);
    const product = await this.findOwnedOrFail(shop.id, productId);

    return {
      message: 'Product retrieved successfully',
      data: this.toProductView(product),
    };
  }

  async update(
    ownerId: string,
    ownerRoles: UserRole[],
    productId: string,
    input: UpdateProductInput,
  ) {
    const shop = await this.assertEligibleShop(ownerId, ownerRoles);
    const product = await this.findOwnedOrFail(shop.id, productId);

    if (input.categoryId !== undefined) {
      await this.categoriesService.assertCategoryExists(input.categoryId);
    }

    const nextSku =
      input.sku !== undefined ? this.normalizeSku(input.sku) : undefined;
    if (nextSku) {
      await this.assertSkuAvailable(shop.id, nextSku, product.id);
    }

    const previousImages = [...product.images];
    const sensitiveChanged = this.applyUpdate(product, input, nextSku);

    if (product.status === ProductStatus.REJECTED && sensitiveChanged) {
      product.status = ProductStatus.PENDING;
      product.rejectionReason = null;
    }

    const saved = await this.productsRepository.save(product);

    if (input.images !== undefined) {
      await this.productImageService.deleteRemoved(
        previousImages,
        saved.images,
      );
    }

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
      data: this.toProductView(saved),
    };
  }

  async hide(ownerId: string, ownerRoles: UserRole[], productId: string) {
    const shop = await this.assertEligibleShop(ownerId, ownerRoles);
    const product = await this.findOwnedOrFail(shop.id, productId);

    product.status = ProductStatus.HIDDEN;
    const saved = await this.productsRepository.save(product);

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
      data: this.toProductView(saved),
    };
  }

  /**
   * Unhide a HIDDEN product back to PENDING for admin review
   * (e.g. seller hid while waiting for approval, then wants it visible in the queue again).
   */
  async unhide(ownerId: string, ownerRoles: UserRole[], productId: string) {
    const shop = await this.assertEligibleShop(ownerId, ownerRoles);
    const product = await this.findOwnedOrFail(shop.id, productId);

    if (product.status !== ProductStatus.HIDDEN) {
      throw new ProductNotHiddenException();
    }

    product.status = ProductStatus.PENDING;
    product.rejectionReason = null;
    const saved = await this.productsRepository.save(product);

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
      data: this.toProductView(saved),
    };
  }

  async assertEligibleShop(
    ownerId: string,
    ownerRoles: UserRole[],
  ): Promise<Shop> {
    if (!ownerRoles.includes(UserRole.SELLER)) {
      throw new ShopNotEligibleException(
        'Only sellers with an approved shop can manage products',
      );
    }

    const shop = await this.shopsRepository.findByOwnerId(ownerId);
    if (
      !shop ||
      shop.status !== ShopStatus.APPROVED ||
      shop.isSuspended
    ) {
      throw new ShopNotEligibleException();
    }

    return shop;
  }

  async findOwnedOrFail(shopId: string, productId: string): Promise<Product> {
    const product = await this.productsRepository.findById(productId);
    if (!product || product.shopId !== shopId) {
      throw new ProductNotFoundException();
    }
    return product;
  }

  async assertSkuAvailable(
    shopId: string,
    sku: string,
    excludeProductId?: string,
  ): Promise<void> {
    const existing = await this.productsRepository.findByShopAndSku(
      shopId,
      sku,
    );
    if (existing && existing.id !== excludeProductId) {
      throw new ProductSkuTakenException();
    }
  }

  toProductView(product: Product) {
    return {
      id: product.id,
      shopId: product.shopId,
      title: product.title,
      description: product.description,
      categoryId: product.categoryId,
      price: Number(product.price),
      stock: product.stock,
      sku: product.sku,
      images: product.images,
      attributes: product.attributes,
      status: product.status,
      rejectionReason: product.rejectionReason,
      createdAt: product.createdAt,
      updatedAt: product.updatedAt,
    };
  }

  normalizeSku(sku?: string | null): string | null {
    if (sku === undefined || sku === null) {
      return null;
    }
    const trimmed = sku.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  toPriceString(price: number): string {
    return price.toFixed(2);
  }

  private applyUpdate(
    product: Product,
    input: UpdateProductInput,
    nextSku: string | null | undefined,
  ): boolean {
    let sensitiveChanged = false;

    for (const field of SENSITIVE_FIELDS) {
      if (field === 'sku') {
        if (nextSku === undefined) {
          continue;
        }
        if (product.sku !== nextSku) {
          product.sku = nextSku;
          sensitiveChanged = true;
        }
        continue;
      }

      if (field === 'price') {
        if (input.price === undefined) {
          continue;
        }
        const nextPrice = this.toPriceString(input.price);
        if (product.price !== nextPrice) {
          product.price = nextPrice;
          sensitiveChanged = true;
        }
        continue;
      }

      if (field === 'images') {
        if (input.images === undefined) {
          continue;
        }
        if (!this.sameJson(product.images, input.images)) {
          product.images = input.images;
          sensitiveChanged = true;
        }
        continue;
      }

      if (field === 'attributes') {
        if (input.attributes === undefined) {
          continue;
        }
        if (!this.sameJson(product.attributes, input.attributes)) {
          product.attributes = input.attributes;
          sensitiveChanged = true;
        }
        continue;
      }

      if (input[field] === undefined) {
        continue;
      }
      if (product[field] !== input[field]) {
        product[field] = input[field] as never;
        sensitiveChanged = true;
      }
    }

    if (input.stock !== undefined) {
      product.stock = input.stock;
    }

    return sensitiveChanged;
  }

  private sameJson(a: unknown, b: unknown): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
  }
}
