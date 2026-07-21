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
  VariantSkuTakenException,
  WarehouseCodeTakenException,
  WarehouseNotFoundException,
} from '../../common/errors/domain.exceptions';
import {
  getSkipTake,
  PaginationInput,
  toPaginatedData,
} from '../../common/pagination';
import { RbacService } from '../../common/rbac/rbac.service';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { ShopsRepository } from '../shops/shops.repository';
import { InventorySlip } from './entities/inventory-slip.entity';
import { StockLedger } from './entities/stock-ledger.entity';
import { Variant } from './entities/variant.entity';
import { Warehouse } from './entities/warehouse.entity';
import { InventorySlipRepository } from './inventory-slip.repository';
import { StockLedgerRepository } from './stock-ledger.repository';
import { VariantRepository } from './variant.repository';
import { WarehouseRepository } from './warehouse.repository';

export interface CreateWarehouseInput {
  code: string;
  address?: string | null;
}

export interface CreateVariantInput {
  sku: string;
  availableStock?: number;
  unitPrice?: number | null;
  isEnrollmentPackage?: boolean;
}

export interface CreateSlipInput {
  sku: string;
  quantity: number;
  type: InventorySlipType;
  warehouseCode?: string | null;
  locationNote?: string | null;
}

export interface ListSlipsInput extends PaginationInput {
  status?: InventorySlipStatus;
}

export interface ListLedgerInput extends PaginationInput {
  sku?: string;
  from?: Date;
  to?: Date;
}

@Injectable()
export class InventoryService {
  constructor(
    private readonly warehouseRepo: WarehouseRepository,
    private readonly variantRepo: VariantRepository,
    private readonly slipRepo: InventorySlipRepository,
    private readonly ledgerRepo: StockLedgerRepository,
    private readonly shopsRepository: ShopsRepository,
    private readonly rbac: RbacService,
    private readonly audit: AuditLogger,
    private readonly dataSource: DataSource,
  ) {}

  // ─── Warehouse ───────────────────────────────────────────────────────────

  async createWarehouse(
    actorId: string,
    actorRoles: UserRole[],
    input: CreateWarehouseInput,
  ) {
    const shop = await this.assertEligibleShop(actorId, actorRoles);

    const existing = await this.warehouseRepo.findByShopAndCode(
      shop.id,
      input.code,
    );
    if (existing) throw new WarehouseCodeTakenException();

    const warehouse = await this.warehouseRepo.insert({
      shopId: shop.id,
      code: input.code,
      address: input.address ?? null,
    });

    this.audit.info({
      action: 'inventory.warehouse.create',
      outcome: 'success',
      actorId,
      resourceType: 'warehouse',
      resourceId: warehouse.id,
      meta: { shopId: shop.id, code: warehouse.code },
    });

    return {
      message: 'Warehouse created successfully',
      data: this.toWarehouseView(warehouse),
    };
  }

  async listWarehouses(actorId: string, actorRoles: UserRole[]) {
    const shop = await this.assertEligibleShop(actorId, actorRoles);
    const warehouses = await this.warehouseRepo.findAllByShop(shop.id);
    return {
      message: 'Warehouses retrieved successfully',
      data: warehouses.map((w) => this.toWarehouseView(w)),
    };
  }

  // ─── Variant ─────────────────────────────────────────────────────────────

  async createVariant(
    actorId: string,
    actorRoles: UserRole[],
    input: CreateVariantInput,
  ) {
    const shop = await this.assertEligibleShop(actorId, actorRoles);

    const existing = await this.variantRepo.findByShopAndSku(
      shop.id,
      input.sku,
    );
    if (existing) throw new VariantSkuTakenException();

    const variant = await this.variantRepo.insert({
      shopId: shop.id,
      sku: input.sku,
      availableStock: input.availableStock ?? 0,
      unitPrice:
        input.unitPrice != null ? String(input.unitPrice) : null,
      isEnrollmentPackage: input.isEnrollmentPackage ?? false,
    });

    this.audit.info({
      action: 'inventory.variant.create',
      outcome: 'success',
      actorId,
      resourceType: 'variant',
      resourceId: variant.id,
      meta: { shopId: shop.id, sku: variant.sku },
    });

    return {
      message: 'Variant created successfully',
      data: this.toVariantView(variant),
    };
  }

  // ─── Slip ─────────────────────────────────────────────────────────────────

  async createSlip(
    actorId: string,
    actorRoles: UserRole[],
    input: CreateSlipInput,
  ) {
    const shop = await this.assertEligibleShop(actorId, actorRoles);

    // Validate SKU belongs to shop
    const variant = await this.variantRepo.findByShopAndSku(shop.id, input.sku);
    if (!variant) throw new VariantNotFoundException();

    // If warehouseCode provided, it must belong to shop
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
      data: this.toSlipView(slip),
    };
  }

  async listSlips(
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
        result.items.map((s) => this.toSlipView(s)),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async getSlip(
    actorId: string,
    actorRoles: UserRole[],
    slipId: string,
  ) {
    const shop = await this.assertEligibleShop(actorId, actorRoles);
    const slip = await this.slipRepo.findByIdAndShop(slipId, shop.id);
    if (!slip) throw new InventorySlipNotFoundException();

    return {
      message: 'Inventory slip retrieved successfully',
      data: this.toSlipView(slip),
    };
  }

  // ─── Ledger ───────────────────────────────────────────────────────────────

  async listLedger(
    actorId: string,
    actorRoles: UserRole[],
    input: ListLedgerInput,
  ) {
    const shop = await this.assertEligibleShop(actorId, actorRoles);
    const result = await this.ledgerRepo.list({
      shopId: shop.id,
      sku: input.sku,
      from: input.from,
      to: input.to,
      page: input.page,
      pageSize: input.pageSize,
    });

    return {
      message: 'Stock ledger retrieved successfully',
      data: toPaginatedData(
        result.items.map((e) => this.toLedgerView(e)),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  // ─── Approve / Reject (Flow 02) — implemented in F4 ─────────────────────

  async approveSlip(
    actorId: string,
    actorRoles: UserRole[],
    slipId: string,
  ): Promise<{ message: string; data: ReturnType<typeof this.toSlipView> }> {
    return this.processSlip(actorId, actorRoles, slipId, 'approve');
  }

  async rejectSlip(
    actorId: string,
    actorRoles: UserRole[],
    slipId: string,
  ): Promise<{ message: string; data: ReturnType<typeof this.toSlipView> }> {
    return this.processSlip(actorId, actorRoles, slipId, 'reject');
  }

  /**
   * Atomic approve / reject — runs inside a DB transaction with pessimistic lock.
   * APPROVE: locks variant row, adjusts availableStock, writes ledger entry.
   * REJECT:  only flips slip status; stock unchanged.
   */
  async processSlip(
    actorId: string,
    actorRoles: UserRole[],
    slipId: string,
    action: 'approve' | 'reject',
  ) {
    const shop = await this.assertEligibleShop(actorId, actorRoles);

    return this.dataSource.transaction(async (manager) => {
      // Load slip inside transaction for visibility
      const slip = await manager.findOne(InventorySlip, {
        where: { id: slipId, shopId: shop.id },
      });
      if (!slip) throw new InventorySlipNotFoundException();
      if (slip.status !== InventorySlipStatus.PENDING) {
        throw new InventorySlipAlreadyProcessedException();
      }

      if (action === 'approve') {
        // Pessimistic lock on variant to prevent race conditions
        const variant = await this.variantRepo.findByShopAndSkuForUpdate(
          shop.id,
          slip.sku,
          manager,
        );
        if (!variant) throw new VariantNotFoundException();

        const quantityBefore = variant.availableStock;
        let quantityAfter: number;

        if (slip.type === InventorySlipType.ADJUST_OUT) {
          if (quantityBefore < slip.quantity) {
            throw new InsufficientStockException();
          }
          quantityAfter = quantityBefore - slip.quantity;
        } else {
          // IN or ADJUST_IN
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
        data: this.toSlipView(slip),
      };
    });
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /**
   * Resolves the shop for the actor.
   * SELLER + WAREHOUSE = shop-scoped (own shop only).
   * For admin approve flows use assertAdminEligible instead.
   */
  async assertEligibleShop(actorId: string, actorRoles: UserRole[]) {
    const canAdd = this.rbac.can(actorRoles, Permission.ADD_INVENTORY);
    const canView = this.rbac.can(actorRoles, Permission.VIEW_INVENTORY);
    if (!canAdd && !canView) {
      throw new ShopNotEligibleException('No inventory access');
    }

    const shop = await this.shopsRepository.findByOwnerId(actorId);
    if (!shop || shop.status !== ShopStatus.APPROVED || shop.isSuspended) {
      throw new ShopNotEligibleException();
    }

    return shop;
  }

  toWarehouseView(w: Warehouse) {
    return {
      id: w.id,
      shopId: w.shopId,
      code: w.code,
      address: w.address,
      createdAt: w.createdAt,
    };
  }

  toVariantView(v: Variant) {
    return {
      id: v.id,
      shopId: v.shopId,
      sku: v.sku,
      availableStock: v.availableStock,
      unitPrice: v.unitPrice != null ? Number(v.unitPrice) : null,
      isEnrollmentPackage: v.isEnrollmentPackage,
      createdAt: v.createdAt,
      updatedAt: v.updatedAt,
    };
  }

  toSlipView(s: InventorySlip) {
    return {
      id: s.id,
      shopId: s.shopId,
      sku: s.sku,
      type: s.type,
      quantity: s.quantity,
      status: s.status,
      warehouseCode: s.warehouseCode,
      locationNote: s.locationNote,
      processedAt: s.processedAt,
      createdAt: s.createdAt,
    };
  }

  toLedgerView(e: StockLedger) {
    return {
      id: e.id,
      slipId: e.slipId,
      sku: e.sku,
      type: e.type,
      quantity: e.quantity,
      quantityBefore: e.quantityBefore,
      quantityAfter: e.quantityAfter,
      recordedAt: e.recordedAt,
    };
  }
}
