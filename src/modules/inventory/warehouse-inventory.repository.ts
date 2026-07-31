import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../common/pagination';
import { Product } from '../products/entities/product.entity';
import { Variant } from './entities/variant.entity';
import { WarehouseInventory } from './entities/warehouse-inventory.entity';

export interface WarehouseStockSummary {
  variantId: string;
  totalAvailable: number;
  totalReserved: number;
}

export interface ListWarehouseStockFilter extends PaginationInput {
  warehouseId: string;
  q?: string;
}

export interface WarehouseStockRow {
  warehouseInventoryId: string;
  variantId: string;
  sku: string;
  productId: string;
  productTitle: string;
  options: Record<string, string> | null;
  sellingPrice: string;
  availableStock: number;
  reservedStock: number;
  updatedAt: Date;
}

@Injectable()
export class WarehouseInventoryRepository {
  constructor(
    @InjectRepository(WarehouseInventory)
    private readonly orm: Repository<WarehouseInventory>,
  ) {}

  /**
   * Find a single inventory row (no lock).
   */
  async findByWarehouseAndVariant(
    warehouseId: string,
    variantId: string,
  ): Promise<WarehouseInventory | null> {
    return this.orm.findOne({ where: { warehouseId, variantId } });
  }

  /**
   * Pessimistic write lock for transactional stock updates.
   */
  async findForUpdate(
    warehouseId: string,
    variantId: string,
    manager: EntityManager,
  ): Promise<WarehouseInventory | null> {
    return manager.findOne(WarehouseInventory, {
      where: { warehouseId, variantId },
      lock: { mode: 'pessimistic_write' },
    });
  }

  /**
   * Get or create an inventory row, then lock it for update.
   * Ensures the row exists before performing stock operations.
   */
  async findOrCreateForUpdate(
    warehouseId: string,
    variantId: string,
    manager: EntityManager,
  ): Promise<WarehouseInventory> {
    let inv = await manager.findOne(WarehouseInventory, {
      where: { warehouseId, variantId },
      lock: { mode: 'pessimistic_write' },
    });

    if (!inv) {
      inv = manager.create(WarehouseInventory, {
        warehouseId,
        variantId,
        availableStock: 0,
        reservedStock: 0,
      });
      inv = await manager.save(WarehouseInventory, inv);
      inv = await manager.findOne(WarehouseInventory, {
        where: { id: inv.id },
        lock: { mode: 'pessimistic_write' },
      });
    }

    return inv!;
  }

  /**
   * Save an inventory row (within or outside a transaction).
   */
  async save(
    inv: WarehouseInventory,
    manager?: EntityManager,
  ): Promise<WarehouseInventory> {
    return manager
      ? manager.save(WarehouseInventory, inv)
      : this.orm.save(inv);
  }

  /**
   * Sum available + reserved stock across all warehouses for a single variant.
   */
  async sumByVariant(variantId: string): Promise<{ available: number; reserved: number }> {
    const result = await this.orm
      .createQueryBuilder('wi')
      .select('COALESCE(SUM(wi.available_stock), 0)', 'available')
      .addSelect('COALESCE(SUM(wi.reserved_stock), 0)', 'reserved')
      .where('wi.variant_id = :variantId', { variantId })
      .getRawOne();

    return {
      available: Number(result.available),
      reserved: Number(result.reserved),
    };
  }

  /**
   * Sum available + reserved stock across all warehouses for multiple variants.
   * Returns a map of variantId → totals.
   */
  async sumByVariantIds(
    variantIds: string[],
  ): Promise<Map<string, { available: number; reserved: number }>> {
    const map = new Map<string, { available: number; reserved: number }>();
    if (variantIds.length === 0) return map;

    const rows = await this.orm
      .createQueryBuilder('wi')
      .select('wi.variant_id', 'variantId')
      .addSelect('COALESCE(SUM(wi.available_stock), 0)', 'available')
      .addSelect('COALESCE(SUM(wi.reserved_stock), 0)', 'reserved')
      .where('wi.variant_id IN (:...variantIds)', { variantIds })
      .groupBy('wi.variant_id')
      .getRawMany();

    for (const row of rows) {
      map.set(row.variantId, {
        available: Number(row.available),
        reserved: Number(row.reserved),
      });
    }

    return map;
  }

  /**
   * List all inventory rows for a given warehouse.
   */
  async findByWarehouse(warehouseId: string): Promise<WarehouseInventory[]> {
    return this.orm.find({
      where: { warehouseId },
      order: { updatedAt: 'DESC' },
    });
  }

  /**
   * List all inventory rows for a given variant (across warehouses).
   */
  async findByVariant(variantId: string): Promise<WarehouseInventory[]> {
    return this.orm.find({
      where: { variantId },
      order: { updatedAt: 'DESC' },
    });
  }

  /**
   * Paginated list of stock in a specific warehouse, joined with variant + product info.
   * Supports search by SKU or product title.
   */
  async listByWarehouse(
    filter: ListWarehouseStockFilter,
  ): Promise<PaginatedResult<WarehouseStockRow>> {
    const qb = this.orm
      .createQueryBuilder('wi')
      .innerJoin(Variant, 'v', 'v.id = wi.variant_id')
      .innerJoin(Product, 'p', 'p.id = v.product_id')
      .select('wi.id', 'warehouseInventoryId')
      .addSelect('v.id', 'variantId')
      .addSelect('v.sku', 'sku')
      .addSelect('v.product_id', 'productId')
      .addSelect('p.title', 'productTitle')
      .addSelect('v.options', 'options')
      .addSelect('v.selling_price', 'sellingPrice')
      .addSelect('wi.available_stock', 'availableStock')
      .addSelect('wi.reserved_stock', 'reservedStock')
      .addSelect('wi.updated_at', 'updatedAt')
      .where('wi.warehouse_id = :warehouseId', {
        warehouseId: filter.warehouseId,
      });

    if (filter.q?.trim()) {
      qb.andWhere('(v.sku ILIKE :q OR p.title ILIKE :q)', {
        q: `%${filter.q.trim()}%`,
      });
    }

    const countQb = qb.clone();
    const total = await countQb.getCount();

    const { skip, take } = getSkipTake(filter);
    const rows = await qb
      .orderBy('wi.available_stock', 'DESC')
      .addOrderBy('v.sku', 'ASC')
      .offset(skip)
      .limit(take)
      .getRawMany();

    const items: WarehouseStockRow[] = rows.map((r) => ({
      warehouseInventoryId: r.warehouseInventoryId,
      variantId: r.variantId,
      sku: r.sku,
      productId: r.productId,
      productTitle: r.productTitle,
      options: typeof r.options === 'string' ? JSON.parse(r.options) : r.options,
      sellingPrice: r.sellingPrice,
      availableStock: Number(r.availableStock),
      reservedStock: Number(r.reservedStock),
      updatedAt: r.updatedAt,
    }));

    return { items, total, page: filter.page, pageSize: filter.pageSize };
  }
}
