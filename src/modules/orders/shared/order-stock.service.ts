import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { InsufficientStockException } from '../../../common/errors/domain.exceptions';
import { VariantRepository } from '../../inventory/variant.repository';

export interface StockLine {
  variantId: string;
  quantity: number;
}

@Injectable()
export class OrderStockService {
  constructor(private readonly variantRepo: VariantRepository) {}

  /** available -= qty, reserved += qty (locked rows). */
  async reserve(lines: StockLine[], manager: EntityManager): Promise<void> {
    const sorted = [...lines].sort((a, b) =>
      a.variantId.localeCompare(b.variantId),
    );

    for (const line of sorted) {
      const variant = await this.variantRepo.findByIdForUpdate(
        line.variantId,
        manager,
      );
      if (!variant) {
        throw new InsufficientStockException('Variant not found while reserving');
      }
      if (variant.availableStock < line.quantity) {
        throw new InsufficientStockException(
          `Insufficient stock for SKU ${variant.sku}`,
        );
      }
      variant.availableStock -= line.quantity;
      variant.reservedStock += line.quantity;
      await this.variantRepo.save(variant, manager);
    }
  }

  /** reserved -= qty, available += qty (cancel / expire). */
  async release(lines: StockLine[], manager: EntityManager): Promise<void> {
    const sorted = [...lines].sort((a, b) =>
      a.variantId.localeCompare(b.variantId),
    );

    for (const line of sorted) {
      const variant = await this.variantRepo.findByIdForUpdate(
        line.variantId,
        manager,
      );
      if (!variant) continue;
      const releaseQty = Math.min(line.quantity, variant.reservedStock);
      variant.reservedStock -= releaseQty;
      variant.availableStock += releaseQty;
      await this.variantRepo.save(variant, manager);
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
      const variant = await this.variantRepo.findByIdForUpdate(
        line.variantId,
        manager,
      );
      if (!variant) continue;
      const qty = Math.min(line.quantity, variant.reservedStock);
      variant.reservedStock -= qty;
      await this.variantRepo.save(variant, manager);
    }
  }
}
