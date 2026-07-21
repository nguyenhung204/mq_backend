import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { InventorySlipStatus } from '../../common/constants/inventory-slip-status';
import { InventorySlipType } from '../../common/constants/inventory-slip-type';
import {
  InventorySlipAlreadyProcessedException,
  InventorySlipNotFoundException,
  InsufficientStockException,
  VariantNotFoundException,
} from '../../common/errors/domain.exceptions';
import { PaginationInput, toPaginatedData } from '../../common/pagination';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { InventorySlip } from './entities/inventory-slip.entity';
import { InventorySlipRepository } from './inventory-slip.repository';
import { InventorySlipService } from './inventory-slip.service';
import { StockLedgerRepository } from './stock-ledger.repository';
import { VariantRepository } from './variant.repository';

export interface AdminListSlipsInput extends PaginationInput {
  status?: InventorySlipStatus;
  shopId?: string;
}

@Injectable()
export class AdminInventoryService {
  constructor(
    private readonly slipRepo: InventorySlipRepository,
    private readonly variantRepo: VariantRepository,
    private readonly ledgerRepo: StockLedgerRepository,
    private readonly slipService: InventorySlipService,
    private readonly audit: AuditLogger,
    private readonly dataSource: DataSource,
  ) {}

  async listSlips(input: AdminListSlipsInput) {
    const result = await this.slipRepo.listAdmin({
      shopId: input.shopId,
      status: input.status,
      page: input.page,
      pageSize: input.pageSize,
    });

    return {
      message: 'Inventory slips retrieved successfully',
      data: toPaginatedData(
        result.items.map((s) => this.slipService.toView(s)),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async getSlip(slipId: string) {
    const slip = await this.slipRepo.findById(slipId);
    if (!slip) throw new InventorySlipNotFoundException();

    return {
      message: 'Inventory slip retrieved successfully',
      data: this.slipService.toView(slip),
    };
  }

  async approveSlip(actorId: string, slipId: string) {
    return this.process(actorId, slipId, 'approve');
  }

  async rejectSlip(actorId: string, slipId: string) {
    return this.process(actorId, slipId, 'reject');
  }

  /**
   * Admin approve / reject — no shop ownership check.
   * Admin finds slip by ID alone, then acts on the slip's shopId + sku.
   */
  private async process(
    actorId: string,
    slipId: string,
    action: 'approve' | 'reject',
  ) {
    return this.dataSource.transaction(async (manager) => {
      const slip = await manager.findOne(InventorySlip, {
        where: { id: slipId },
      });
      if (!slip) throw new InventorySlipNotFoundException();
      if (slip.status !== InventorySlipStatus.PENDING) {
        throw new InventorySlipAlreadyProcessedException();
      }

      if (action === 'approve') {
        const variant = await this.variantRepo.findByShopAndSkuForUpdate(
          slip.shopId,
          slip.sku,
          manager,
        );
        if (!variant) throw new VariantNotFoundException();

        const quantityBefore = variant.availableStock;
        let quantityAfter: number;

        if (slip.type === InventorySlipType.ADJUST_OUT) {
          if (quantityBefore < slip.quantity) throw new InsufficientStockException();
          quantityAfter = quantityBefore - slip.quantity;
        } else {
          quantityAfter = quantityBefore + slip.quantity;
        }

        variant.availableStock = quantityAfter;
        await this.variantRepo.save(variant, manager);

        slip.status = InventorySlipStatus.APPROVED;
        slip.processedAt = new Date();
        await this.slipRepo.save(slip, manager);

        await this.ledgerRepo.insert(
          {
            slipId: slip.id,
            shopId: slip.shopId,
            sku: slip.sku,
            type: slip.type,
            quantity: slip.quantity,
            quantityBefore,
            quantityAfter,
          },
          manager,
        );
      } else {
        slip.status = InventorySlipStatus.REJECTED;
        slip.processedAt = new Date();
        await this.slipRepo.save(slip, manager);
      }

      this.audit.info({
        action: `admin.inventory.slip.${action}`,
        outcome: 'success',
        actorId,
        resourceType: 'inventory_slip',
        resourceId: slip.id,
        meta: { shopId: slip.shopId, sku: slip.sku, type: slip.type },
      });

      return {
        message:
          action === 'approve'
            ? 'Inventory slip approved and stock updated'
            : 'Inventory slip rejected',
        data: this.slipService.toView(slip),
      };
    });
  }
}
