import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { InventoryTransferStatus } from '../../common/constants/inventory-transfer-status';
import { getSkipTake, PaginatedResult, PaginationInput } from '../../common/pagination';
import { InventoryTransfer } from './entities/inventory-transfer.entity';
import { InventoryTransferItem } from './entities/inventory-transfer-item.entity';

export interface ListTransfersFilter extends PaginationInput {
  status?: InventoryTransferStatus;
  fromWarehouseId?: string;
  toWarehouseId?: string;
  /** Restrict to transfers touching a warehouse of this shop. */
  shopId?: string;
}

@Injectable()
export class InventoryTransferRepository {
  constructor(
    @InjectRepository(InventoryTransfer)
    private readonly transfers: Repository<InventoryTransfer>,
    @InjectRepository(InventoryTransferItem)
    private readonly items: Repository<InventoryTransferItem>,
  ) {}

  async insert(data: Partial<InventoryTransfer>): Promise<InventoryTransfer> {
    const entity = this.transfers.create(data);
    return this.transfers.save(entity);
  }

  async save(transfer: InventoryTransfer): Promise<InventoryTransfer> {
    return this.transfers.save(transfer);
  }

  async findById(id: string): Promise<InventoryTransfer | null> {
    return this.transfers.findOne({ where: { id } });
  }

  async list(filter: ListTransfersFilter): Promise<PaginatedResult<InventoryTransfer>> {
    const qb = this.transfers.createQueryBuilder('t');

    if (filter.status) {
      qb.andWhere('t.status = :status', { status: filter.status });
    }
    if (filter.fromWarehouseId) {
      qb.andWhere('t.from_warehouse_id = :from', { from: filter.fromWarehouseId });
    }
    if (filter.toWarehouseId) {
      qb.andWhere('t.to_warehouse_id = :to', { to: filter.toWarehouseId });
    }

    if (filter.shopId) {
      qb.andWhere(
        `(t.from_warehouse_id IN (SELECT w.id FROM warehouses w WHERE w.shop_id = :shopId)
          OR t.to_warehouse_id IN (SELECT w.id FROM warehouses w WHERE w.shop_id = :shopId))`,
        { shopId: filter.shopId },
      );
    }

    const { skip, take } = getSkipTake(filter);
    qb.orderBy('t.created_at', 'DESC').skip(skip).take(take);
    const [items, total] = await qb.getManyAndCount();
    return { items, total, page: filter.page, pageSize: filter.pageSize };
  }

  async insertItems(data: Array<Partial<InventoryTransferItem>>): Promise<InventoryTransferItem[]> {
    const entities = data.map((d) => this.items.create(d));
    return this.items.save(entities);
  }

  async findItemsByTransferId(transferId: string, manager?: EntityManager): Promise<InventoryTransferItem[]> {
    const repo = manager ? manager.getRepository(InventoryTransferItem) : this.items;
    return repo.find({ where: { transferId }, order: { sku: 'ASC' } });
  }

  async saveItems(items: InventoryTransferItem[]): Promise<InventoryTransferItem[]> {
    return this.items.save(items);
  }
}
