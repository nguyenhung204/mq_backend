import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { ShopStatus } from '../../common/constants/shop-status';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../common/pagination';
import { Shop } from './entities/shop.entity';

export interface InsertShopData {
  ownerId: string;
  name: string;
  taxId: string;
  countryCode: string;
  documentUrl: string;
  bankInfo?: {
    bankName: string;
    accountNumber: string;
    accountName: string;
    qrUrl?: string | null;
  } | null;
}

export interface ListShopsFilter extends PaginationInput {
  status?: ShopStatus;
  /** N1: limit the list to one shop (a staff account bound to it) */
  onlyShopId?: string;
}

@Injectable()
export class ShopsRepository {
  constructor(
    @InjectRepository(Shop)
    private readonly orm: Repository<Shop>,
  ) {}

  async findById(id: string): Promise<Shop | null> {
    return this.orm.findOne({ where: { id } });
  }

  async findByIds(ids: string[]): Promise<Shop[]> {
    if (ids.length === 0) return [];
    return this.orm.find({ where: { id: In(ids) } });
  }

  async findByOwnerId(ownerId: string): Promise<Shop | null> {
    return this.orm.findOne({ where: { ownerId } });
  }

  async findByName(name: string): Promise<Shop | null> {
    return this.orm
      .createQueryBuilder('shop')
      .where('LOWER(shop.name) = LOWER(:name)', { name })
      .getOne();
  }

  async findByTaxIdAndCountry(
    taxId: string,
    countryCode: string,
  ): Promise<Shop | null> {
    return this.orm.findOne({
      where: { taxId, countryCode: countryCode.toUpperCase() },
    });
  }

  async insert(data: InsertShopData): Promise<Shop> {
    const shop = this.orm.create({
      ownerId: data.ownerId,
      name: data.name,
      taxId: data.taxId,
      countryCode: data.countryCode.toUpperCase(),
      documentUrl: data.documentUrl,
      bankInfo: data.bankInfo ?? null,
      status: ShopStatus.PENDING,
    });
    return this.orm.save(shop);
  }

  async save(shop: Shop): Promise<Shop> {
    return this.orm.save(shop);
  }

  async list(filter: ListShopsFilter): Promise<PaginatedResult<Shop>> {
    const qb = this.orm.createQueryBuilder('shop');

    if (filter.status) {
      qb.where('shop.status = :status', { status: filter.status });
    }
    if (filter.onlyShopId) {
      qb.andWhere('shop.id = :onlyShopId', { onlyShopId: filter.onlyShopId });
    }

    const { skip, take } = getSkipTake(filter);
    qb.orderBy('shop.createdAt', 'DESC').skip(skip).take(take);

    const [items, total] = await qb.getManyAndCount();
    return {
      items,
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }
}
