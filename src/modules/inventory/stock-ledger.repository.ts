import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { InventorySlipType } from '../../common/constants/inventory-slip-type';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../common/pagination';
import { StockLedger } from './entities/stock-ledger.entity';

export interface InsertLedgerData {
  slipId: string;
  slipItemId: string;
  shopId: string;
  warehouseId: string;
  sku: string;
  type: InventorySlipType;
  quantity: number;
  quantityBefore: number;
  quantityAfter: number;
}

export interface ListLedgerFilter extends PaginationInput {
  shopId: string;
  sku?: string;
  from?: Date;
  to?: Date;
}

@Injectable()
export class StockLedgerRepository {
  constructor(
    @InjectRepository(StockLedger)
    private readonly orm: Repository<StockLedger>,
  ) {}

  /**
   * Insert a ledger entry within an existing transaction.
   * Always called inside the approve transaction — manager is required.
   */
  async insert(
    data: InsertLedgerData,
    manager: EntityManager,
  ): Promise<StockLedger> {
    const entry = manager.create(StockLedger, {
      slipId: data.slipId,
      slipItemId: data.slipItemId,
      shopId: data.shopId,
      warehouseId: data.warehouseId,
      sku: data.sku,
      type: data.type,
      quantity: data.quantity,
      quantityBefore: data.quantityBefore,
      quantityAfter: data.quantityAfter,
    });
    return manager.save(StockLedger, entry);
  }

  /** True when any ledger row already references this slip / transfer. */
  async existsForSlip(
    slipId: string,
    manager: EntityManager,
  ): Promise<boolean> {
    return manager.exists(StockLedger, { where: { slipId } });
  }

  async list(
    filter: ListLedgerFilter,
  ): Promise<PaginatedResult<StockLedger>> {
    const qb = this.orm
      .createQueryBuilder('ledger')
      .where('ledger.shopId = :shopId', { shopId: filter.shopId });

    if (filter.sku) {
      qb.andWhere('ledger.sku = :sku', { sku: filter.sku });
    }
    if (filter.from) {
      qb.andWhere('ledger.recordedAt >= :from', { from: filter.from });
    }
    if (filter.to) {
      qb.andWhere('ledger.recordedAt <= :to', { to: filter.to });
    }

    const { skip, take } = getSkipTake(filter);
    qb.orderBy('ledger.recordedAt', 'DESC').skip(skip).take(take);

    const [items, total] = await qb.getManyAndCount();
    return { items, total, page: filter.page, pageSize: filter.pageSize };
  }
}
