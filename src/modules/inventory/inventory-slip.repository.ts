import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { InventorySlipStatus } from '../../common/constants/inventory-slip-status';
import { InventorySlipType } from '../../common/constants/inventory-slip-type';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../common/pagination';
import { InventorySlip } from './entities/inventory-slip.entity';

export interface InsertSlipData {
  shopId: string;
  code: string;
  type: InventorySlipType;
  createdByUserId: string;
  warehouseCode?: string | null;
  locationNote?: string | null;
}

export interface ListSlipsFilter extends PaginationInput {
  shopId: string;
  status?: InventorySlipStatus;
}

/** Admin cross-shop list — shopId is optional. */
export interface AdminListSlipsFilter extends PaginationInput {
  shopId?: string;
  status?: InventorySlipStatus;
}

@Injectable()
export class InventorySlipRepository {
  constructor(
    @InjectRepository(InventorySlip)
    private readonly orm: Repository<InventorySlip>,
  ) {}

  async findById(id: string): Promise<InventorySlip | null> {
    return this.orm.findOne({ where: { id } });
  }

  async findByIdAndShop(
    id: string,
    shopId: string,
  ): Promise<InventorySlip | null> {
    return this.orm.findOne({ where: { id, shopId } });
  }

  async insert(data: InsertSlipData): Promise<InventorySlip> {
    const slip = this.orm.create({
      shopId: data.shopId,
      code: data.code,
      type: data.type,
      createdByUserId: data.createdByUserId,
      status: InventorySlipStatus.PENDING,
      warehouseCode: data.warehouseCode ?? null,
      locationNote: data.locationNote ?? null,
      processedAt: null,
    });
    return this.orm.save(slip);
  }

  async save(
    slip: InventorySlip,
    manager?: EntityManager,
  ): Promise<InventorySlip> {
    return manager
      ? manager.save(InventorySlip, slip)
      : this.orm.save(slip);
  }

  async list(filter: ListSlipsFilter): Promise<PaginatedResult<InventorySlip>> {
    const qb = this.orm
      .createQueryBuilder('slip')
      .where('slip.shopId = :shopId', { shopId: filter.shopId });

    if (filter.status) {
      qb.andWhere('slip.status = :status', { status: filter.status });
    }

    const { skip, take } = getSkipTake(filter);
    qb.orderBy('slip.createdAt', 'DESC').skip(skip).take(take);

    const [items, total] = await qb.getManyAndCount();
    return { items, total, page: filter.page, pageSize: filter.pageSize };
  }

  async listAdmin(
    filter: AdminListSlipsFilter,
  ): Promise<PaginatedResult<InventorySlip>> {
    const qb = this.orm.createQueryBuilder('slip');

    if (filter.shopId) {
      qb.andWhere('slip.shopId = :shopId', { shopId: filter.shopId });
    }
    if (filter.status) {
      qb.andWhere('slip.status = :status', { status: filter.status });
    }

    const { skip, take } = getSkipTake(filter);
    qb.orderBy('slip.createdAt', 'DESC').skip(skip).take(take);

    const [items, total] = await qb.getManyAndCount();
    return { items, total, page: filter.page, pageSize: filter.pageSize };
  }

  async findByIds(ids: string[]): Promise<InventorySlip[]> {
    if (ids.length === 0) return [];
    return this.orm.find({ where: { id: In(ids) } });
  }
}
