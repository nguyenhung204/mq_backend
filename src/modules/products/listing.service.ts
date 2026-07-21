import { Injectable } from '@nestjs/common';
import { toPaginatedData } from '../../common/pagination';
import { Product } from './entities/product.entity';
import {
  OUT_OF_STOCK_WATERMARK_TEXT,
  ProductDisplayMode,
} from './listing.constants';
import {
  ListPublicProductsFilter,
  ProductsRepository,
} from './products.repository';

@Injectable()
export class ListingService {
  constructor(private readonly productsRepository: ProductsRepository) {}

  async list(filter: ListPublicProductsFilter) {
    const result = await this.productsRepository.listPublic(filter);
    return {
      message: 'Product listing retrieved successfully',
      data: toPaginatedData(
        result.items.map((item) => this.toListingCard(item)),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  toListingCard(product: Product) {
    const outOfStock = product.stock <= 0;
    return {
      id: product.id,
      title: product.title,
      price: Number(product.price),
      thumbnailUrl: product.images[0] ?? null,
      stock: product.stock,
      displayMode: outOfStock
        ? ProductDisplayMode.OUT_OF_STOCK_WATERMARK
        : ProductDisplayMode.NORMAL,
      watermarkText: outOfStock ? { ...OUT_OF_STOCK_WATERMARK_TEXT } : null,
    };
  }
}
