import { Injectable } from '@nestjs/common';
import { ShopStatus } from '../../common/constants/shop-status';
import { UserRole } from '../../common/constants/user-role';
import {
  ProductNotFoundException,
  ProductSkuTakenException,
  ShopNotEligibleException,
} from '../../common/errors/domain.exceptions';
import { toPaginatedData } from '../../common/pagination';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { Shop } from '../shops/entities/shop.entity';
import { ShopsRepository } from '../shops/shops.repository';
import { CategoriesService } from './categories.service';
import { Product } from './entities/product.entity';
import {
  ListProductsFilter,
  ProductsRepository,
} from './products.repository';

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

@Injectable()
export class ProductsService {
  constructor(
    private readonly productsRepository: ProductsRepository,
    private readonly shopsRepository: ShopsRepository,
    private readonly categoriesService: CategoriesService,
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
}
