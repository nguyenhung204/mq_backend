import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../common/pagination';
import { Variant } from './entities/variant.entity';

export interface InsertVariantData {
  shopId: string;
  productId: string;
  sku: string;
  sellingPrice: string;
  availableStock?: number;
  options?: Record<string, string> | null;
  images?: string[];
  costPrice?: string | null;
  isEnrollmentPackage?: boolean;
}

export interface ListVariantsFilter extends PaginationInput {
  shopId: string;
  productId?: string;
  q?: string;
}

@Injectable()
export class VariantRepository {
  constructor(
    @InjectRepository(Variant)
    private readonly orm: Repository<Variant>,
  ) {}

  async findById(id: string): Promise<Variant | null> {
    return this.orm.findOne({ where: { id } });
  }

  async findByIds(ids: string[]): Promise<Variant[]> {
    if (ids.length === 0) return [];
    return this.orm.find({ where: { id: In(ids) } });
  }

  async findByShopAndSku(
    shopId: string,
    sku: string,
  ): Promise<Variant | null> {
    return this.orm.findOne({ where: { shopId, sku } });
  }

  async findByShopAndSkus(
    shopId: string,
    skus: string[],
  ): Promise<Variant[]> {
    if (skus.length === 0) return [];
    return this.orm.find({ where: { shopId, sku: In(skus) } });
  }

  async findBySkus(skus: string[]): Promise<Variant[]> {
    if (skus.length === 0) return [];
    return this.orm.find({ where: { sku: In(skus) } });
  }

  async findByProductId(productId: string): Promise<Variant[]> {
    return this.orm.find({
      where: { productId },
      order: { createdAt: 'ASC' },
    });
  }

  async findByProductIds(productIds: string[]): Promise<Variant[]> {
    if (productIds.length === 0) return [];
    return this.orm.find({
      where: { productId: In(productIds) },
      order: { createdAt: 'ASC' },
    });
  }

  async list(filter: ListVariantsFilter): Promise<PaginatedResult<Variant>> {
    const qb = this.orm
      .createQueryBuilder('variant')
      .where('variant.shopId = :shopId', { shopId: filter.shopId });

    if (filter.productId) {
      qb.andWhere('variant.productId = :productId', {
        productId: filter.productId,
      });
    }

    if (filter.q?.trim()) {
      qb.andWhere('variant.sku ILIKE :q', {
        q: `%${filter.q.trim()}%`,
      });
    }

    const { skip, take } = getSkipTake(filter);
    qb.orderBy('variant.createdAt', 'DESC').skip(skip).take(take);

    const [items, total] = await qb.getManyAndCount();
    return { items, total, page: filter.page, pageSize: filter.pageSize };
  }

  /**
   * Lock variant row for the duration of a transaction (pessimistic write lock).
   * Used during approve to prevent race conditions on availableStock.
   */
  async findByShopAndSkuForUpdate(
    shopId: string,
    sku: string,
    manager: EntityManager,
  ): Promise<Variant | null> {
    return manager.findOne(Variant, {
      where: { shopId, sku },
      lock: { mode: 'pessimistic_write' },
    });
  }

  async findByIdForUpdate(
    id: string,
    manager: EntityManager,
  ): Promise<Variant | null> {
    return manager.findOne(Variant, {
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
  }

  async insert(
    data: InsertVariantData,
    manager?: EntityManager,
  ): Promise<Variant> {
    const repo = manager ? manager.getRepository(Variant) : this.orm;
    const variant = repo.create({
      shopId: data.shopId,
      productId: data.productId,
      sku: data.sku,
      sellingPrice: data.sellingPrice,
      availableStock: data.availableStock ?? 0,
      options: data.options ?? null,
      images: data.images ?? [],
      costPrice: data.costPrice ?? null,
      isEnrollmentPackage: data.isEnrollmentPackage ?? false,
    });
    return repo.save(variant);
  }

  async save(variant: Variant, manager?: EntityManager): Promise<Variant> {
    return manager ? manager.save(Variant, variant) : this.orm.save(variant);
  }
}
