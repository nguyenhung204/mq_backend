import { Injectable } from '@nestjs/common';
import { ProductNotFoundException } from '../../../common/errors/domain.exceptions';
import { toPaginatedData } from '../../../common/pagination';
import { VariantRepository } from '../../inventory/variant.repository';
import { Product } from '../entities/product.entity';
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
  ) {}

  async list(filter: ListPublicProductsFilter) {
    const result = await this.productsRepository.listPublic(filter);
    const productIds = result.items.map((p) => p.id);
    const [stockMap, priceMap] = await Promise.all([
      this.productsRepository.sumStockByProductIds(productIds),
      this.productsRepository.priceRangeByProductIds(productIds),
    ]);

    return {
      message: 'Product listing retrieved successfully',
      data: toPaginatedData(
        result.items.map((item) =>
          this.toListingCard(
            item,
            stockMap.get(item.id) ?? 0,
            priceMap.get(item.id),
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

    const variants = await this.variantRepository.findByProductId(product.id);
    const stock =
      (await this.productsRepository.sumStockByProductIds([product.id])).get(
        product.id,
      ) ?? 0;
    const detail = toPublicProductDetail(product, variants, stock);
    const outOfStock = stock <= 0;

    return {
      message: 'Product retrieved successfully',
      data: {
        ...detail,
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
  ) {
    const outOfStock = stock <= 0;
    const minPrice = priceRange?.minPrice ?? 0;
    const maxPrice = priceRange?.maxPrice ?? 0;
    return {
      id: product.id,
      title: product.title,
      /** Lowest sell price (FE can show range via minPrice/maxPrice). */
      price: minPrice,
      minPrice,
      maxPrice,
      thumbnailUrl: product.images?.[0] ?? null,
      stock,
      displayMode: outOfStock
        ? ProductDisplayMode.OUT_OF_STOCK_WATERMARK
        : ProductDisplayMode.NORMAL,
      watermarkText: outOfStock ? { ...OUT_OF_STOCK_WATERMARK_TEXT } : null,
    };
  }
}
