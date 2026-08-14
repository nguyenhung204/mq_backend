import { HttpStatus, Injectable } from '@nestjs/common';
import { ShopStatus } from '../../../common/constants/shop-status';
import {
  DomainException,
  ProductNotFoundException,
} from '../../../common/errors/domain.exceptions';
import { ErrorCode } from '../../../common/errors/error-codes';
import { toPaginatedData } from '../../../common/pagination';
import { VariantRepository } from '../../inventory/variant.repository';
import { WarehouseInventoryRepository } from '../../inventory/warehouse-inventory.repository';
import { ShopsRepository } from '../../shops/shops.repository';
import { UsersService } from '../../users/users.service';
import { Product } from '../entities/product.entity';
import { CategoriesRepository } from '../categories/categories.repository';
import {
  OUT_OF_STOCK_WATERMARK_TEXT,
  ProductDisplayMode,
} from './listing.constants';
import { toPublicProductDetail } from '../shared/product.mapper';
import {
  ListPublicProductsFilter,
  ProductPriceRange,
  ProductsRepository,
} from '../catalog/products.repository';

@Injectable()
export class ListingService {
  constructor(
    private readonly productsRepository: ProductsRepository,
    private readonly variantRepository: VariantRepository,
    private readonly warehouseInvRepo: WarehouseInventoryRepository,
    private readonly categoriesRepo: CategoriesRepository,
    private readonly shopsRepository: ShopsRepository,
    private readonly usersService: UsersService,
  ) {}

  async list(filter: ListPublicProductsFilter) {
    if (
      filter.minPrice != null &&
      filter.maxPrice != null &&
      filter.minPrice > filter.maxPrice
    ) {
      throw new DomainException(
        ErrorCode.VALIDATION_ERROR,
        'minPrice must be less than or equal to maxPrice',
        HttpStatus.BAD_REQUEST,
      );
    }

    // Resolve category + all descendants for inclusive filtering
    let resolvedFilter = { ...filter };
    if (filter.categoryId) {
      const categoryIds = await this.categoriesRepo.findDescendantIds(filter.categoryId);
      resolvedFilter = { ...filter, categoryIds };
    }

    const result = await this.productsRepository.listPublic(resolvedFilter);
    const productIds = result.items.map((p) => p.id);
    const shopIds = [...new Set(result.items.map((p) => p.shopId))];
    const [stockMap, priceMap, shops] = await Promise.all([
      this.productsRepository.sumStockByProductIds(productIds),
      this.productsRepository.priceRangeByProductIds(productIds),
      this.shopsRepository.findByIds(shopIds),
    ]);
    const shopNameMap = new Map(shops.map((s) => [s.id, s.name]));

    return {
      message: 'Product listing retrieved successfully',
      data: toPaginatedData(
        result.items.map((item) =>
          this.toListingCard(
            item,
            stockMap.get(item.id) ?? 0,
            priceMap.get(item.id),
            shopNameMap.get(item.shopId) ?? null,
          ),
        ),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async getById(productId: string) {
    const product = await this.productsRepository.findPublicById(productId);
    if (!product) throw new ProductNotFoundException();

    const [variants, stockMap, shop] = await Promise.all([
      this.variantRepository.findByProductId(product.id),
      this.productsRepository.sumStockByProductIds([product.id]),
      this.shopsRepository.findById(product.shopId),
    ]);
    const stock = stockMap.get(product.id) ?? 0;

    // Fetch per-variant stock for PDP variant display
    const variantIds = variants.map((v) => v.id);
    const variantStockMap = await this.warehouseInvRepo.sumByVariantIds(variantIds);

    const detail = toPublicProductDetail(product, variants, stock, variantStockMap);
    const outOfStock = stock <= 0;

    let shopPublic: {
      id: string;
      name: string;
      logoUrl: string | null;
      contactEmail: string | null;
    } | null = null;
    if (shop && shop.status === ShopStatus.APPROVED && !shop.isSuspended) {
      const owner = await this.usersService.findById(shop.ownerId);
      shopPublic = {
        id: shop.id,
        name: shop.name,
        logoUrl: shop.logoUrl,
        contactEmail: owner?.email ?? null,
      };
    }

    return {
      message: 'Product retrieved successfully',
      data: {
        ...detail,
        shop: shopPublic,
        displayMode: outOfStock
          ? ProductDisplayMode.OUT_OF_STOCK_WATERMARK
          : ProductDisplayMode.NORMAL,
        watermarkText: outOfStock ? { ...OUT_OF_STOCK_WATERMARK_TEXT } : null,
      },
    };
  }

  toListingCard(
    product: Product,
    stock: number,
    priceRange?: ProductPriceRange,
    shopName?: string | null,
  ) {
    const outOfStock = stock <= 0;
    const minPrice = priceRange?.minPrice ?? 0;
    const maxPrice = priceRange?.maxPrice ?? 0;
    return {
      id: product.id,
      shopId: product.shopId,
      shopName: shopName ?? null,
      title: product.title,
      /** Lowest sell price (FE can show range via minPrice/maxPrice). */
      price: minPrice,
      minPrice,
      maxPrice,
      thumbnailUrl: product.images?.[0] ?? null,
      stock,
      ratingAvg: Number(product.ratingAvg ?? 0),
      reviewCount: product.reviewCount ?? 0,
      countryCodes: product.countryCodes ?? ['VN'],
      displayMode: outOfStock
        ? ProductDisplayMode.OUT_OF_STOCK_WATERMARK
        : ProductDisplayMode.NORMAL,
      watermarkText: outOfStock ? { ...OUT_OF_STOCK_WATERMARK_TEXT } : null,
    };
  }
}
