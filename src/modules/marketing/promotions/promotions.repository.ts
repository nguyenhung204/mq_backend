import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import { PromotionStatus } from '../../../common/constants/promotion-status';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../../common/pagination';
import { Promotion } from '../entities/promotion.entity';
import { PromotionScope } from '../../../common/constants/promotion-scope';
import { PromotionType } from '../../../common/constants/promotion-type';

export interface InsertPromotionData {
  shopId: string | null;
  createdByUserId: string;
  name: string;
  type: PromotionType;
  discountValue: string;
  code: string | null;
  budget: string | null;
  startAt: Date;
  endAt: Date;
  scopeType: PromotionScope;
  skus: string[];
  categoryIds: string[];
  status: PromotionStatus;
}

export interface ListPromotionsFilter extends PaginationInput {
  status?: PromotionStatus;
  shopId?: string;
}

@Injectable()
export class PromotionsRepository {
  constructor(
    @InjectRepository(Promotion)
    private readonly orm: Repository<Promotion>,
  ) {}

  async findById(id: string): Promise<Promotion | null> {
    return this.orm.findOne({ where: { id } });
  }

  async findByCode(code: string): Promise<Promotion | null> {
    return this.orm
      .createQueryBuilder('promo')
      .where('UPPER(promo.code) = UPPER(:code)', { code })
      .getOne();
  }

  async insert(data: InsertPromotionData): Promise<Promotion> {
    const row = this.orm.create({
      shopId: data.shopId,
      createdByUserId: data.createdByUserId,
      name: data.name,
      type: data.type,
      discountValue: data.discountValue,
      code: data.code,
      budget: data.budget,
      startAt: data.startAt,
      endAt: data.endAt,
      scopeType: data.scopeType,
      skus: data.skus,
      categoryIds: data.categoryIds,
      status: data.status,
      rejectionReason: null,
    });
    return this.orm.save(row);
  }

  async save(promo: Promotion): Promise<Promotion> {
    return this.orm.save(promo);
  }

  async list(filter: ListPromotionsFilter): Promise<PaginatedResult<Promotion>> {
    const qb = this.orm.createQueryBuilder('promo');

    if (filter.status) {
      qb.andWhere('promo.status = :status', { status: filter.status });
    }
    if (filter.shopId) {
      qb.andWhere('promo.shopId = :shopId', { shopId: filter.shopId });
    }

    const { skip, take } = getSkipTake(filter);
    qb.orderBy('promo.createdAt', 'DESC').skip(skip).take(take);

    const [items, total] = await qb.getManyAndCount();
    return { items, total, page: filter.page, pageSize: filter.pageSize };
  }

  async findExpiredActive(before: Date, limit: number): Promise<Promotion[]> {
    return this.orm.find({
      where: {
        status: PromotionStatus.ACTIVE,
        endAt: LessThan(before),
      },
      order: { endAt: 'ASC' },
      take: limit,
    });
  }

  async markExpired(ids: string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const result = await this.orm
      .createQueryBuilder()
      .update(Promotion)
      .set({ status: PromotionStatus.EXPIRED })
      .where('id IN (:...ids)', { ids })
      .andWhere('status = :status', { status: PromotionStatus.ACTIVE })
      .execute();
    return result.affected ?? 0;
  }
}
