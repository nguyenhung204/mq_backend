import { Injectable } from '@nestjs/common';
import { Permission, PermissionScope } from '../../../common/constants/permissions';
import { ShopStatus } from '../../../common/constants/shop-status';
import { UserRole } from '../../../common/constants/user-role';
import {
  ProductNotFoundException,
  ShopNotEligibleException,
  VariantNotFoundException,
} from '../../../common/errors/domain.exceptions';
import { resolvePermissionScope } from '../../../common/rbac/role-permission.matrix';
import { Variant } from '../../inventory/entities/variant.entity';
import { VariantRepository } from '../../inventory/variant.repository';
import { Shop } from '../../shops/entities/shop.entity';
import { ShopsRepository } from '../../shops/shops.repository';
import { UsersService } from '../../users/users.service';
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
    private readonly usersService: UsersService,
  ) {}

  async assertEligibleShop(
    ownerId: string,
    ownerRoles: UserRole[],
    requestedShopId?: string | null,
  ): Promise<Shop> {
    // ALL-scope roles (WAREHOUSE, ADMIN, SUPER_ADMIN) can specify a shop
    const scope = resolvePermissionScope(ownerRoles, Permission.VIEW_PROD_BKG);
    // N1: a staff account bound to a shop (users.shop_id) ignores a requested shopId and works on its own shop, like a seller
    if (
      scope === PermissionScope.ALL &&
      requestedShopId &&
      !(await this.usersService.resolveStaffBoundShopId(ownerId, ownerRoles))
    ) {
      const shop = await this.shopsRepository.findById(requestedShopId);
      if (!shop || shop.status !== ShopStatus.APPROVED || shop.isSuspended) {
        throw new ShopNotEligibleException();
      }
      return shop;
    }

    if (scope === PermissionScope.ALL) {
      // Fallback: resolve via user.shopId (staff) or owner
      return this.resolveActorShop(ownerId);
    }

    // SHOP scope — must be SELLER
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

  private async resolveActorShop(actorId: string): Promise<Shop> {
    const user = await this.usersService.findById(actorId);
    if (user?.shopId) {
      const shop = await this.shopsRepository.findById(user.shopId);
      if (shop && shop.status === ShopStatus.APPROVED && !shop.isSuspended) {
        return shop;
      }
    }
    const shop = await this.shopsRepository.findByOwnerId(actorId);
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
