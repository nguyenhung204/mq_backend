import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { InsufficientStockException } from '../../../common/errors/domain.exceptions';
import { WarehouseInventoryRepository } from '../../inventory/warehouse-inventory.repository';

export interface StockLine {
  variantId: string;
  warehouseId: string;
  quantity: number;
}

@Injectable()
export class OrderStockService {
  constructor(
    private readonly warehouseInvRepo: WarehouseInventoryRepository,
  ) {}

  /** available -= qty, reserved += qty (locked rows). */
  async reserve(lines: StockLine[], manager: EntityManager): Promise<void> {
    const sorted = [...lines].sort((a, b) =>
      a.variantId.localeCompare(b.variantId),
    );

    for (const line of sorted) {
      const inv = await this.warehouseInvRepo.findOrCreateForUpdate(
        line.warehouseId,
        line.variantId,
        manager,
      );
      if (inv.availableStock < line.quantity) {
        throw new InsufficientStockException(
          `Insufficient stock for variant ${line.variantId} in warehouse ${line.warehouseId}`,
        );
      }
      inv.availableStock -= line.quantity;
      inv.reservedStock += line.quantity;
      await this.warehouseInvRepo.save(inv, manager);
    }
  }

  /** reserved -= qty, available += qty (cancel / expire). */
  async release(lines: StockLine[], manager: EntityManager): Promise<void> {
    const sorted = [...lines].sort((a, b) =>
      a.variantId.localeCompare(b.variantId),
    );

    for (const line of sorted) {
      const inv = await this.warehouseInvRepo.findForUpdate(
        line.warehouseId,
        line.variantId,
        manager,
      );
      if (!inv) continue;
      const releaseQty = Math.min(line.quantity, inv.reservedStock);
      inv.reservedStock -= releaseQty;
      inv.availableStock += releaseQty;
      await this.warehouseInvRepo.save(inv, manager);
    }
  }

  /** reserved -= qty only (DELIVERED — stock left the warehouse). */
  async consumeReserved(
    lines: StockLine[],
    manager: EntityManager,
  ): Promise<void> {
    const sorted = [...lines].sort((a, b) =>
      a.variantId.localeCompare(b.variantId),
    );

    for (const line of sorted) {
      const inv = await this.warehouseInvRepo.findForUpdate(
        line.warehouseId,
        line.variantId,
        manager,
      );
      if (!inv) continue;
      const qty = Math.min(line.quantity, inv.reservedStock);
      inv.reservedStock -= qty;
      await this.warehouseInvRepo.save(inv, manager);
    }
  }
}
