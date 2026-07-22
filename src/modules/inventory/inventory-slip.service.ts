import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { InventorySlipStatus } from '../../common/constants/inventory-slip-status';
import { InventorySlipType } from '../../common/constants/inventory-slip-type';
import { Permission } from '../../common/constants/permissions';
import { ShopStatus } from '../../common/constants/shop-status';
import { UserRole } from '../../common/constants/user-role';
import {
  InventorySlipAlreadyProcessedException,
  InventorySlipNotFoundException,
  InsufficientStockException,
  ShopNotEligibleException,
  VariantNotFoundException,
  WarehouseNotFoundException,
} from '../../common/errors/domain.exceptions';
import { PaginationInput, toPaginatedData } from '../../common/pagination';
import { RbacService } from '../../common/rbac/rbac.service';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { ShopsRepository } from '../shops/shops.repository';
import { InventorySlip } from './entities/inventory-slip.entity';
import { InventorySlipRepository } from './inventory-slip.repository';
import { StockLedgerRepository } from './stock-ledger.repository';
import { VariantRepository } from './variant.repository';
import { WarehouseRepository } from './warehouse.repository';

export interface CreateSlipInput {
  sku: string;
  quantity: number;
  type: InventorySlipType;
  unitCost?: number | null;
  warehouseCode?: string | null;
  locationNote?: string | null;
}

export interface ListSlipsInput extends PaginationInput {
  status?: InventorySlipStatus;
}

@Injectable()
export class InventorySlipService {
  constructor(
    private readonly slipRepo: InventorySlipRepository,
    private readonly variantRepo: VariantRepository,
    private readonly warehouseRepo: WarehouseRepository,
    private readonly ledgerRepo: StockLedgerRepository,
    private readonly shopsRepository: ShopsRepository,
    private readonly rbac: RbacService,
    private readonly audit: AuditLogger,
    private readonly dataSource: DataSource,
  ) {}

  async create(
    actorId: string,
    actorRoles: UserRole[],
    input: CreateSlipInput,
  ) {
    const shop = await this.assertEligibleShop(actorId, actorRoles);

    const variant = await this.variantRepo.findByShopAndSku(shop.id, input.sku);
    if (!variant) throw new VariantNotFoundException();

    if (input.warehouseCode) {
      const warehouse = await this.warehouseRepo.findByShopAndCode(
        shop.id,
        input.warehouseCode,
      );
      if (!warehouse) throw new WarehouseNotFoundException();
    }

    const slip = await this.slipRepo.insert({
      shopId: shop.id,
      sku: input.sku,
      type: input.type,
      quantity: input.quantity,
      unitCost:
        input.unitCost != null ? Number(input.unitCost).toFixed(2) : null,
      warehouseCode: input.warehouseCode ?? null,
      locationNote: input.locationNote ?? null,
    });

    this.audit.info({
      action: 'inventory.slip.create',
      outcome: 'success',
      actorId,
      resourceType: 'inventory_slip',
      resourceId: slip.id,
      meta: { shopId: shop.id, sku: slip.sku, type: slip.type, quantity: slip.quantity },
    });

    return {
      message: 'Inventory slip created successfully',
      data: this.toView(slip),
    };
  }

  async list(
    actorId: string,
    actorRoles: UserRole[],
    input: ListSlipsInput,
  ) {
    const shop = await this.assertEligibleShop(actorId, actorRoles);
    const result = await this.slipRepo.list({
      shopId: shop.id,
      status: input.status,
      page: input.page,
      pageSize: input.pageSize,
    });

    return {
      message: 'Inventory slips retrieved successfully',
      data: toPaginatedData(
        result.items.map((s) => this.toView(s)),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async getById(
    actorId: string,
    actorRoles: UserRole[],
    slipId: string,
  ) {
    const shop = await this.assertEligibleShop(actorId, actorRoles);
    const slip = await this.slipRepo.findByIdAndShop(slipId, shop.id);
    if (!slip) throw new InventorySlipNotFoundException();

    return {
      message: 'Inventory slip retrieved successfully',
      data: this.toView(slip),
    };
  }

  async approve(actorId: string, actorRoles: UserRole[], slipId: string) {
    return this.process(actorId, actorRoles, slipId, 'approve');
  }

  async reject(actorId: string, actorRoles: UserRole[], slipId: string) {
    return this.process(actorId, actorRoles, slipId, 'reject');
  }

  /**
   * Atomic approve / reject inside a DB transaction.
   *
   * APPROVE: pessimistic-locks the variant row, adjusts availableStock, writes ledger.
   * REJECT: flips slip status only — stock unchanged.
   */
  async process(
    actorId: string,
    actorRoles: UserRole[],
    slipId: string,
    action: 'approve' | 'reject',
  ) {
    const shop = await this.assertEligibleShop(actorId, actorRoles);

    return this.dataSource.transaction(async (manager) => {
      const slip = await manager.findOne(InventorySlip, {
        where: { id: slipId, shopId: shop.id },
      });
      if (!slip) throw new InventorySlipNotFoundException();
      if (slip.status !== InventorySlipStatus.PENDING) {
        throw new InventorySlipAlreadyProcessedException();
      }

      if (action === 'approve') {
        const variant = await this.variantRepo.findByShopAndSkuForUpdate(
          shop.id,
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
        // Keep SKU cost_price in sync with latest inbound unit cost when provided
        if (
          slip.unitCost != null &&
          (slip.type === InventorySlipType.IN ||
            slip.type === InventorySlipType.ADJUST_IN)
        ) {
          variant.costPrice = slip.unitCost;
        }
        await this.variantRepo.save(variant, manager);

        slip.status = InventorySlipStatus.APPROVED;
        slip.processedAt = new Date();
        await this.slipRepo.save(slip, manager);

        await this.ledgerRepo.insert(
          {
            slipId: slip.id,
            shopId: shop.id,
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
        action: `inventory.slip.${action}`,
        outcome: 'success',
        actorId,
        resourceType: 'inventory_slip',
        resourceId: slip.id,
        meta: { shopId: shop.id, sku: slip.sku, type: slip.type },
      });

      return {
        message:
          action === 'approve'
            ? 'Inventory slip approved and stock updated'
            : 'Inventory slip rejected',
        data: this.toView(slip),
      };
    });
  }

  toView(s: InventorySlip) {
    return {
      id: s.id,
      shopId: s.shopId,
      sku: s.sku,
      type: s.type,
      quantity: s.quantity,
      unitCost: s.unitCost != null ? Number(s.unitCost) : null,
      status: s.status,
      warehouseCode: s.warehouseCode,
      locationNote: s.locationNote,
      processedAt: s.processedAt,
      createdAt: s.createdAt,
    };
  }

  private async assertEligibleShop(actorId: string, actorRoles: UserRole[]) {
    const allowed =
      this.rbac.can(actorRoles, Permission.ADD_INVENTORY) ||
      this.rbac.can(actorRoles, Permission.VIEW_INVENTORY) ||
      this.rbac.can(actorRoles, Permission.EDIT_INVENTORY);
    if (!allowed) throw new ShopNotEligibleException('No inventory access');

    const shop = await this.shopsRepository.findByOwnerId(actorId);
    if (!shop || shop.status !== ShopStatus.APPROVED || shop.isSuspended) {
      throw new ShopNotEligibleException();
    }
    return shop;
  }
}
