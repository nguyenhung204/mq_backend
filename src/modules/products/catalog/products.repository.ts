import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { ProductStatus } from '../../../common/constants/product-status';
import { ShopStatus } from '../../../common/constants/shop-status';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../../common/pagination';
import { Product } from '../entities/product.entity';

export interface InsertProductData {
  shopId: string;
  title: string;
  description: string;
  categoryId: string;
  images?: string[];
  attributes: Record<string, unknown> | null;
  countryCodes?: string[];
}

export interface ProductPriceRange {
  minPrice: number;
  maxPrice: number;
}

export interface ListProductsFilter extends PaginationInput {
  shopId?: string;
  status?: ProductStatus;
}

/** UI-19: price orders use the lowest variant price, the price a listing card shows. */
export const LISTING_SORTS = ['price-low', 'price-high'] as const;
export type ListingSort = (typeof LISTING_SORTS)[number];

export interface ListPublicProductsFilter extends PaginationInput {
  q?: string;
  categoryId?: string;
  categoryIds?: string[];
  shopId?: string;
  countryCode?: string;
  minPrice?: number;
  maxPrice?: number;
  sort?: ListingSort;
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

  async insert(
    data: InsertProductData,
    manager?: EntityManager,
  ): Promise<Product> {
    const repo = manager ? manager.getRepository(Product) : this.orm;
    const product = repo.create({
      shopId: data.shopId,
      title: data.title,
      description: data.description,
      categoryId: data.categoryId,
      images: data.images ?? [],
      attributes: data.attributes,
      status: ProductStatus.PENDING,
      rejectionReason: null,
      countryCodes: data.countryCodes ?? ['VN'],
    });
    return repo.save(product);
  }

  async save(product: Product, manager?: EntityManager): Promise<Product> {
    return manager
      ? manager.save(Product, product)
      : this.orm.save(product);
  }

  async list(filter: ListProductsFilter): Promise<PaginatedResult<Product>> {
    const qb = this.orm.createQueryBuilder('product');

    if (filter.shopId) {
      qb.andWhere('product.shopId = :shopId', { shopId: filter.shopId });
    }
    if (filter.status) {
      qb.andWhere('product.status = :status', { status: filter.status });
    }

    const { skip, take } = getSkipTake(filter);
    qb.orderBy('product.createdAt', 'DESC').skip(skip).take(take);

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
      .where('product.status = :productStatus', {
        productStatus: ProductStatus.ACTIVE,
      })
      .andWhere(
        `EXISTS (
          SELECT 1 FROM shops shop
          WHERE shop.id = product.shop_id
            AND shop.status = :shopStatus
            AND shop.is_suspended = :isSuspended
        )`,
        {
          shopStatus: ShopStatus.APPROVED,
          isSuspended: false,
        },
      );

    if (filter.categoryIds && filter.categoryIds.length > 0) {
      qb.andWhere('product.categoryId IN (:...categoryIds)', {
        categoryIds: filter.categoryIds,
      });
    } else if (filter.categoryId) {
      qb.andWhere('product.categoryId = :categoryId', {
        categoryId: filter.categoryId,
      });
    }

    if (filter.q?.trim()) {
      qb.andWhere('product.title ILIKE :q', {
        q: `%${filter.q.trim()}%`,
      });
    }

    if (filter.shopId) {
      qb.andWhere('product.shopId = :shopId', { shopId: filter.shopId });
    }

    if (filter.countryCode) {
      qb.andWhere(':countryCode = ANY(product.country_codes)', {
        countryCode: filter.countryCode.toUpperCase(),
      });
    }

    if (filter.minPrice != null || filter.maxPrice != null) {
      qb.andWhere(
        `EXISTS (
          SELECT 1 FROM inventory_variants v
          WHERE v.product_id = product.id
            AND (:minPrice::numeric IS NULL OR v.selling_price >= :minPrice)
            AND (:maxPrice::numeric IS NULL OR v.selling_price <= :maxPrice)
        )`,
        {
          minPrice: filter.minPrice ?? null,
          maxPrice: filter.maxPrice ?? null,
        },
      );
    }

    const { skip, take } = getSkipTake(filter);
    if (filter.sort) {
      qb.addSelect(
        `COALESCE((SELECT MIN(v.selling_price) FROM inventory_variants v WHERE v.product_id = product.id), 0)`,
        'listing_price',
      ).orderBy('listing_price', filter.sort === 'price-low' ? 'ASC' : 'DESC');
    }
    // the id makes the order total: equal prices / dates never repeat or skip a product between two pages
    qb.addOrderBy('product.createdAt', 'DESC').addOrderBy('product.id', 'ASC').skip(skip).take(take);

    const [items, total] = await qb.getManyAndCount();
    return {
      items,
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }

  async sumStockByProductIds(
    productIds: string[],
  ): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    if (productIds.length === 0) return map;

    const rows: Array<{ product_id: string; stock: string }> =
      await this.orm.manager.query(
        `
        SELECT v.product_id, COALESCE(SUM(wi.available_stock), 0)::text AS stock
        FROM inventory_variants v
        LEFT JOIN warehouse_inventories wi ON wi.variant_id = v.id
        WHERE v.product_id = ANY($1::uuid[])
        GROUP BY v.product_id
        `,
        [productIds],
      );

    for (const row of rows) {
      map.set(row.product_id, Number(row.stock));
    }
    for (const id of productIds) {
      if (!map.has(id)) map.set(id, 0);
    }
    return map;
  }

  async priceRangeByProductIds(
    productIds: string[],
  ): Promise<Map<string, ProductPriceRange>> {
    const map = new Map<string, ProductPriceRange>();
    if (productIds.length === 0) return map;

    const rows: Array<{
      product_id: string;
      min_price: string;
      max_price: string;
    }> = await this.orm.manager.query(
      `
      SELECT
        product_id,
        MIN(selling_price)::text AS min_price,
        MAX(selling_price)::text AS max_price
      FROM inventory_variants
      WHERE product_id = ANY($1::uuid[])
      GROUP BY product_id
      `,
      [productIds],
    );

    for (const row of rows) {
      map.set(row.product_id, {
        minPrice: Number(row.min_price),
        maxPrice: Number(row.max_price),
      });
    }
    return map;
  }

  async findByIds(ids: string[]): Promise<Product[]> {
    if (ids.length === 0) return [];
    return this.orm.find({ where: { id: In(ids) } });
  }

  /**
   * Public PDP: ACTIVE product whose shop is APPROVED and not suspended.
   */
  async findPublicById(productId: string): Promise<Product | null> {
    return this.orm
      .createQueryBuilder('product')
      .where('product.id = :productId', { productId })
      .andWhere('product.status = :productStatus', {
        productStatus: ProductStatus.ACTIVE,
      })
      .andWhere(
        `EXISTS (
          SELECT 1 FROM shops shop
          WHERE shop.id = product.shop_id
            AND shop.status = :shopStatus
            AND shop.is_suspended = :isSuspended
        )`,
        {
          shopStatus: ShopStatus.APPROVED,
          isSuspended: false,
        },
      )
      .getOne();
  }
}
