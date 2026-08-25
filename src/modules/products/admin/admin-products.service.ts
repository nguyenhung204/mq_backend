import { Injectable } from '@nestjs/common';
import { NotificationType } from '../../../common/constants/notification-type';
import { ProductStatus } from '../../../common/constants/product-status';
import {
  ProductNotFoundException,
  ProductNotPendingException,
  ShopNotFoundException,
} from '../../../common/errors/domain.exceptions';
import { toPaginatedData } from '../../../common/pagination';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { NotificationCenter } from '../../notifications/notification-center.service';
import { ShopsRepository } from '../../shops/shops.repository';
import { Product } from '../entities/product.entity';
import {
  ListProductsFilter,
  ProductsRepository,
} from '../catalog/products.repository';
import { ProductsService } from '../catalog/products.service';

@Injectable()
export class AdminProductsService {
  constructor(
    private readonly productsRepository: ProductsRepository,
    private readonly productsService: ProductsService,
    private readonly shopsRepository: ShopsRepository,
    private readonly notificationCenter: NotificationCenter,
    private readonly audit: AuditLogger,
  ) {}

  async list(filter: ListProductsFilter) {
    const result = await this.productsRepository.list(filter);
    const views = await Promise.all(
      result.items.map((item) => this.productsService.toProductViewAsync(item)),
    );
    return {
      message: 'Products retrieved successfully',
      data: toPaginatedData(views, result.total, {
        page: result.page,
        pageSize: result.pageSize,
      }),
    };
  }

  async approve(actorId: string, productId: string) {
    const product = await this.findOrFail(productId);
    if (product.status !== ProductStatus.PENDING) {
      throw new ProductNotPendingException();
    }

    product.status = ProductStatus.ACTIVE;
    product.rejectionReason = null;
    const saved = await this.productsRepository.save(product);

    await this.notifyOwner(saved, {
      title: 'Product approved',
      body: `Your product "${saved.title}" has been approved and is now live`,
      type: NotificationType.PRODUCT_APPROVED,
    });

    this.audit.info({
      action: 'admin.product.approve',
      outcome: 'success',
      actorId,
      resourceType: 'product',
      resourceId: saved.id,
      meta: { shopId: saved.shopId },
    });

    return {
      message: 'Product approved successfully',
      data: await this.productsService.toProductViewAsync(saved),
    };
  }

  async reject(actorId: string, productId: string, reason: string) {
    const product = await this.findOrFail(productId);
    if (product.status !== ProductStatus.PENDING) {
      throw new ProductNotPendingException();
    }

    product.status = ProductStatus.REJECTED;
    product.rejectionReason = reason;
    const saved = await this.productsRepository.save(product);

    await this.notifyOwner(saved, {
      title: 'Product rejected',
      body: `Your product "${saved.title}" was rejected: ${reason}`,
      type: NotificationType.PRODUCT_REJECTED,
    });

    this.audit.info({
      action: 'admin.product.reject',
      outcome: 'success',
      actorId,
      resourceType: 'product',
      resourceId: saved.id,
      reason,
      meta: { shopId: saved.shopId },
    });

    return {
      message: 'Product rejected',
      data: await this.productsService.toProductViewAsync(saved),
    };
  }

  async hide(actorId: string, productId: string) {
    const product = await this.findOrFail(productId);

    product.status = ProductStatus.HIDDEN;
    const saved = await this.productsRepository.save(product);

    await this.notifyOwner(saved, {
      title: 'Product hidden',
      body: `Your product "${saved.title}" has been hidden by an administrator`,
      type: NotificationType.PRODUCT_HIDDEN,
    });

    this.audit.info({
      action: 'admin.product.hide',
      outcome: 'success',
      actorId,
      resourceType: 'product',
      resourceId: saved.id,
      meta: { shopId: saved.shopId },
    });

    return {
      message: 'Product hidden successfully',
      data: await this.productsService.toProductViewAsync(saved),
    };
  }

  async unhide(actorId: string, productId: string) {
    const product = await this.findOrFail(productId);

    if (product.status !== ProductStatus.HIDDEN) {
      throw new ProductNotPendingException();
    }

    product.status = ProductStatus.PENDING;
    const saved = await this.productsRepository.save(product);

    await this.notifyOwner(saved, {
      title: 'Product unhidden',
      body: `Your product "${saved.title}" has been unhidden by an administrator and is pending review`,
      type: NotificationType.PRODUCT_APPROVED,
    });

    this.audit.info({
      action: 'admin.product.unhide',
      outcome: 'success',
      actorId,
      resourceType: 'product',
      resourceId: saved.id,
      meta: { shopId: saved.shopId },
    });

    return {
      message: 'Product unhidden successfully',
      data: await this.productsService.toProductViewAsync(saved),
    };
  }

  private async findOrFail(productId: string): Promise<Product> {
    const product = await this.productsRepository.findById(productId);
    if (!product) {
      throw new ProductNotFoundException();
    }
    return product;
  }

  private async notifyOwner(
    product: Product,
    input: {
      title: string;
      body: string;
      type: NotificationType;
    },
  ): Promise<void> {
    const shop = await this.shopsRepository.findById(product.shopId);
    if (!shop) {
      throw new ShopNotFoundException();
    }

    await this.notificationCenter.dispatch({
      type: input.type,
      meta: { productId: product.id, shopId: product.shopId },
      context: {
        shopId: product.shopId,
        title: input.title,
        body: input.body,
      },
    });
  }
}
