import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ProductStatus } from '../../common/constants/product-status';
import { ShopStatus } from '../../common/constants/shop-status';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../common/pagination';
import { Shop } from '../shops/entities/shop.entity';
import { Product } from './entities/product.entity';

export interface InsertProductData {
  shopId: string;
  title: string;
  description: string;
  categoryId: string;
  price: string;
  stock: number;
  sku: string | null;
  images: string[];
  attributes: Record<string, unknown> | null;
}

export interface ListProductsFilter extends PaginationInput {
  shopId?: string;
  status?: ProductStatus;
}

export interface ListPublicProductsFilter extends PaginationInput {
  q?: string;
  categoryId?: string;
}

@Injectable()
export class ProductsRepository {
  constructor(
    @InjectRepository(Product)
    private readonly orm: Repository<Product>,
  ) {}

  async findById(id: string): Promise<Product | null> {
    return this.orm.findOne({ where: { id } });
  }

  async findByShopAndSku(
    shopId: string,
    sku: string,
  ): Promise<Product | null> {
    return this.orm.findOne({ where: { shopId, sku } });
  }

  async insert(data: InsertProductData): Promise<Product> {
    const product = this.orm.create({
      shopId: data.shopId,
      title: data.title,
      description: data.description,
      categoryId: data.categoryId,
      price: data.price,
      stock: data.stock,
      sku: data.sku,
      images: data.images,
      attributes: data.attributes,
      status: ProductStatus.PENDING,
      rejectionReason: null,
    });
    return this.orm.save(product);
  }

  async save(product: Product): Promise<Product> {
    return this.orm.save(product);
  }

  async list(filter: ListProductsFilter): Promise<PaginatedResult<Product>> {
    const qb = this.orm.createQueryBuilder('product');

    if (filter.shopId) {
      qb.andWhere('product.shop_id = :shopId', { shopId: filter.shopId });
    }
    if (filter.status) {
      qb.andWhere('product.status = :status', { status: filter.status });
    }

    const { skip, take } = getSkipTake(filter);
    qb.orderBy('product.created_at', 'DESC').skip(skip).take(take);

    const [items, total] = await qb.getManyAndCount();
    return {
      items,
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }

  async listPublic(
    filter: ListPublicProductsFilter,
  ): Promise<PaginatedResult<Product>> {
    const qb = this.orm
      .createQueryBuilder('product')
      .innerJoin(Shop, 'shop', 'shop.id = product.shop_id')
      .where('product.status = :productStatus', {
        productStatus: ProductStatus.ACTIVE,
      })
      .andWhere('shop.status = :shopStatus', {
        shopStatus: ShopStatus.APPROVED,
      })
      .andWhere('shop.is_suspended = :isSuspended', { isSuspended: false });

    if (filter.categoryId) {
      qb.andWhere('product.category_id = :categoryId', {
        categoryId: filter.categoryId,
      });
    }

    if (filter.q?.trim()) {
      qb.andWhere('product.title ILIKE :q', {
        q: `%${filter.q.trim()}%`,
      });
    }

    const { skip, take } = getSkipTake(filter);
    qb.orderBy('product.created_at', 'DESC').skip(skip).take(take);

    const [items, total] = await qb.getManyAndCount();
    return {
      items,
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }
}
