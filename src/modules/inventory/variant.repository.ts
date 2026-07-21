import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../common/pagination';
import { Variant } from './entities/variant.entity';

export interface InsertVariantData {
  shopId: string;
  sku: string;
  availableStock?: number;
  unitPrice?: string | null;
  isEnrollmentPackage?: boolean;
}

export interface ListVariantsFilter extends PaginationInput {
  shopId: string;
  q?: string;
}

@Injectable()
export class VariantRepository {
  constructor(
    @InjectRepository(Variant)
    private readonly orm: Repository<Variant>,
  ) {}

  async findByShopAndSku(
    shopId: string,
    sku: string,
  ): Promise<Variant | null> {
    return this.orm.findOne({ where: { shopId, sku } });
  }

  async list(filter: ListVariantsFilter): Promise<PaginatedResult<Variant>> {
    const qb = this.orm
      .createQueryBuilder('variant')
      .where('variant.shopId = :shopId', { shopId: filter.shopId });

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

  async insert(data: InsertVariantData): Promise<Variant> {
    const variant = this.orm.create({
      shopId: data.shopId,
      sku: data.sku,
      availableStock: data.availableStock ?? 0,
      unitPrice: data.unitPrice ?? null,
      isEnrollmentPackage: data.isEnrollmentPackage ?? false,
    });
    return this.orm.save(variant);
  }

  async save(variant: Variant, manager?: EntityManager): Promise<Variant> {
    return manager ? manager.save(Variant, variant) : this.orm.save(variant);
  }
}
