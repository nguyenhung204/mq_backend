import { Injectable } from '@nestjs/common';
import { ShopStatus } from '../../../common/constants/shop-status';
import { UserRole } from '../../../common/constants/user-role';
import {
  ProductNotFoundException,
  ShopNotEligibleException,
  VariantNotFoundException,
} from '../../../common/errors/domain.exceptions';
import { Variant } from '../../inventory/entities/variant.entity';
import { VariantRepository } from '../../inventory/variant.repository';
import { Shop } from '../../shops/entities/shop.entity';
import { ShopsRepository } from '../../shops/shops.repository';
import { Product } from '../entities/product.entity';
import { ProductsRepository } from '../catalog/products.repository';

/**
 * Shared ownership / eligibility checks for seller product operations.
 */
@Injectable()
export class ProductAccessService {
  constructor(
    private readonly shopsRepository: ShopsRepository,
    private readonly productsRepository: ProductsRepository,
    private readonly variantRepository: VariantRepository,
  ) {}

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
    if (!shop || shop.status !== ShopStatus.APPROVED || shop.isSuspended) {
      throw new ShopNotEligibleException();
    }

    return shop;
  }

  async findOwnedProductOrFail(
    shopId: string,
    productId: string,
  ): Promise<Product> {
    const product = await this.productsRepository.findById(productId);
    if (!product || product.shopId !== shopId) {
      throw new ProductNotFoundException();
    }
    return product;
  }

  async findOwnedVariantOrFail(
    shopId: string,
    productId: string,
    variantId: string,
  ): Promise<Variant> {
    const variant = await this.variantRepository.findById(variantId);
    if (
      !variant ||
      variant.shopId !== shopId ||
      variant.productId !== productId
    ) {
      throw new VariantNotFoundException();
    }
    return variant;
  }
}
