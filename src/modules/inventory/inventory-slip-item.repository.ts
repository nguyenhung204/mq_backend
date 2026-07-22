import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { InventorySlipItem } from './entities/inventory-slip-item.entity';

export interface InsertSlipItemData {
  slipId: string;
  sku: string;
  quantity: number;
  unitCost?: string | null;
}

@Injectable()
export class InventorySlipItemRepository {
  constructor(
    @InjectRepository(InventorySlipItem)
    private readonly orm: Repository<InventorySlipItem>,
  ) {}

  async insertMany(
    rows: InsertSlipItemData[],
    manager?: EntityManager,
  ): Promise<InventorySlipItem[]> {
    const repo = manager ? manager.getRepository(InventorySlipItem) : this.orm;
    const entities = rows.map((row) =>
      repo.create({
        slipId: row.slipId,
        sku: row.sku,
        quantity: row.quantity,
        unitCost: row.unitCost ?? null,
      }),
    );
    return repo.save(entities);
  }

  async findBySlipId(slipId: string): Promise<InventorySlipItem[]> {
    return this.orm.find({
      where: { slipId },
      order: { sku: 'ASC' },
    });
  }

  async findBySlipIds(
    slipIds: string[],
  ): Promise<Map<string, InventorySlipItem[]>> {
    const map = new Map<string, InventorySlipItem[]>();
    if (slipIds.length === 0) return map;

    const items = await this.orm.find({
      where: { slipId: In(slipIds) },
      order: { sku: 'ASC' },
    });

    for (const item of items) {
      const list = map.get(item.slipId) ?? [];
      list.push(item);
      map.set(item.slipId, list);
    }
    return map;
  }

  async findBySlipIdWithManager(
    slipId: string,
    manager: EntityManager,
  ): Promise<InventorySlipItem[]> {
    return manager.find(InventorySlipItem, {
      where: { slipId },
      order: { sku: 'ASC' },
    });
  }
}
