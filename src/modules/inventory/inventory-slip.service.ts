import { Injectable } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { DataSource } from 'typeorm';
import { InventorySlipStatus } from '../../common/constants/inventory-slip-status';
import { InventorySlipType } from '../../common/constants/inventory-slip-type';
import { Permission, PermissionScope } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import {
  InventorySlipAlreadyProcessedException,
  InventorySlipDuplicateSkuException,
  InventorySlipNotFoundException,
  InsufficientStockException,
  ShopNotEligibleException,
  VariantNotFoundException,
  WarehouseNotFoundException,
} from '../../common/errors/domain.exceptions';
import { PaginationInput, toPaginatedData } from '../../common/pagination';
import { RbacService } from '../../common/rbac/rbac.service';
import { resolvePermissionScope } from '../../common/rbac/role-permission.matrix';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { ShopsService } from '../shops/shops.service';
import { InventorySlipItem } from './entities/inventory-slip-item.entity';
import { InventorySlip } from './entities/inventory-slip.entity';
import { InventorySlipItemRepository } from './inventory-slip-item.repository';
import { InventorySlipRepository } from './inventory-slip.repository';
import { StockLedgerRepository } from './stock-ledger.repository';
import { VariantRepository } from './variant.repository';
import { WarehouseInventoryRepository } from './warehouse-inventory.repository';
import { WarehouseRepository } from './warehouse.repository';
import { InventoryNotifyService } from './inventory-notify.service';

export interface CreateSlipItemInput {
  sku: string;
  quantity: number;
}

export interface CreateSlipInput {
  type: InventorySlipType;
  items: CreateSlipItemInput[];
  warehouseCode: string;
  locationNote?: string | null;
}

export interface ListSlipsInput extends PaginationInput {
  status?: InventorySlipStatus;
}

@Injectable()
export class InventorySlipService {
  constructor(
    private readonly slipRepo: InventorySlipRepository,
    private readonly itemRepo: InventorySlipItemRepository,
    private readonly variantRepo: VariantRepository,
    private readonly warehouseRepo: WarehouseRepository,
    private readonly warehouseInvRepo: WarehouseInventoryRepository,
    private readonly ledgerRepo: StockLedgerRepository,
    private readonly shopsService: ShopsService,
    private readonly rbac: RbacService,
    private readonly audit: AuditLogger,
    private readonly notify: InventoryNotifyService,
    private readonly dataSource: DataSource,
  ) {}

  async create(
    actorId: string,
    actorRoles: UserRole[],
    input: CreateSlipInput & { shopId?: string },
  ) {
    const shop = await this.shopsService.resolveShopForInventory(
      actorId,
      actorRoles,
      input.shopId,
    );
    this.assertUniqueSkus(input.items);

    for (const line of input.items) {
      const variant = await this.variantRepo.findByShopAndSku(
        shop.id,
        line.sku,
      );
      if (!variant) throw new VariantNotFoundException();
    }

    const warehouse = await this.warehouseRepo.findByShopAndCode(
      shop.id,
      input.warehouseCode,
    );
    if (!warehouse) throw new WarehouseNotFoundException();

    const slip = await this.slipRepo.insert({
      shopId: shop.id,
      code: this.generateSlipCode(),
      type: input.type,
      createdByUserId: actorId,
      warehouseCode: input.warehouseCode,
      locationNote: input.locationNote ?? null,
    });

    const items = await this.itemRepo.insertMany(
      input.items.map((line) => ({
        slipId: slip.id,
        sku: line.sku,
        quantity: line.quantity,
        unitCost: null,
      })),
    );

    this.audit.info({
      action: 'inventory.slip.create',
      outcome: 'success',
      actorId,
      resourceType: 'inventory_slip',
      resourceId: slip.id,
      meta: {
        shopId: shop.id,
        code: slip.code,
        type: slip.type,
        itemCount: items.length,
      },
    });

    // Notify approvers about new pending slip
    this.notify.notifySlipPending({
      shopId: shop.id,
      slipCode: slip.code,
      slipId: slip.id,
      type: slip.type,
      createdByUserId: actorId,
    }).catch(() => {}); // fire-and-forget

    return {
      message: 'Inventory slip created successfully',
      data: this.toView(slip, items),
    };
  }

  async list(
    actorId: string,
    actorRoles: UserRole[],
    input: ListSlipsInput & { shopId?: string },
  ) {
    const shop = await this.shopsService.resolveShopForInventory(
      actorId,
      actorRoles,
      input.shopId,
    );
    const result = await this.slipRepo.list({
      shopId: shop.id,
      status: input.status,
      page: input.page,
      pageSize: input.pageSize,
    });

    const itemsBySlip = await this.itemRepo.findBySlipIds(
      result.items.map((s) => s.id),
    );

    return {
      message: 'Inventory slips retrieved successfully',
      data: toPaginatedData(
        result.items.map((s) =>
          this.toView(s, itemsBySlip.get(s.id) ?? []),
        ),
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
    const shop = await this.shopsService.resolveShopForInventory(actorId, actorRoles);
    const slip = await this.slipRepo.findByIdAndShop(slipId, shop.id);
    if (!slip) throw new InventorySlipNotFoundException();
    const items = await this.itemRepo.findBySlipId(slip.id);

    return {
      message: 'Inventory slip retrieved successfully',
      data: this.toView(slip, items),
    };
  }

  async approve(actorId: string, actorRoles: UserRole[], slipId: string) {
    return this.process(actorId, actorRoles, slipId, 'approve');
  }

  async reject(actorId: string, actorRoles: UserRole[], slipId: string) {
    return this.process(actorId, actorRoles, slipId, 'reject');
  }

  /**
   * Admin approve / reject — no shop ownership check unless `shopId` confines the slip to one shop.
   */
  async processAsAdmin(
    actorId: string,
    slipId: string,
    action: 'approve' | 'reject',
    shopId: string | null = null,
  ) {
    return this.processInternal(actorId, slipId, action, shopId);
  }

  /**
   * Atomic approve / reject inside a DB transaction.
   *
   * APPROVE: for each item, lock variant, adjust stock, write one ledger row.
   * REJECT: flips slip status only — stock unchanged.
   */
  async process(
    actorId: string,
    actorRoles: UserRole[],
    slipId: string,
    action: 'approve' | 'reject',
  ) {
    const permScope = resolvePermissionScope(actorRoles, Permission.EDIT_INVENTORY);
    if (permScope === PermissionScope.ALL) {
      // WAREHOUSE / ADMIN / SUPER_ADMIN → no shop constraint, except N1: a staff account bound to a shop is confined to it
      const bound = await this.shopsService.resolveStaffBoundShopId(actorId, actorRoles);
      return this.processInternal(actorId, slipId, action, bound);
    }
    const shop = await this.shopsService.resolveShopForInventory(actorId, actorRoles);
    return this.processInternal(actorId, slipId, action, shop.id);
  }

  private async processInternal(
    actorId: string,
    slipId: string,
    action: 'approve' | 'reject',
    shopId: string | null,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const where = shopId ? { id: slipId, shopId } : { id: slipId };
      // P2: lock the slip row so two concurrent approvals serialize; the
      // loser re-reads a non-PENDING status and is rejected.
      const slip = await manager.findOne(InventorySlip, {
        where,
        lock: { mode: 'pessimistic_write' },
      });
      if (!slip) throw new InventorySlipNotFoundException();
      if (slip.status !== InventorySlipStatus.PENDING) {
        throw new InventorySlipAlreadyProcessedException();
      }

      const items = await this.itemRepo.findBySlipIdWithManager(
        slip.id,
        manager,
      );

      if (action === 'approve') {
        // Defense in depth: a PENDING slip that already has ledger rows was
        // applied before (legacy race); never apply it twice.
        if (await this.ledgerRepo.existsForSlip(slip.id, manager)) {
          throw new InventorySlipAlreadyProcessedException();
        }
        // Resolve warehouse from slip.warehouseCode
        const warehouse = await this.warehouseRepo.findByShopAndCode(
          slip.shopId,
          slip.warehouseCode,
          manager,
        );
        if (!warehouse) throw new WarehouseNotFoundException();

        for (const item of items) {
          const variant = await this.variantRepo.findByShopAndSku(
            slip.shopId,
            item.sku,
            manager,
          );
          if (!variant) throw new VariantNotFoundException();

          // Lock the warehouse_inventories row
          const inv = await this.warehouseInvRepo.findOrCreateForUpdate(
            warehouse.id,
            variant.id,
            manager,
          );

          const quantityBefore = inv.availableStock;
          let quantityAfter: number;

          if (slip.type === InventorySlipType.ADJUST_OUT) {
            if (quantityBefore < item.quantity) {
              throw new InsufficientStockException();
            }
            quantityAfter = quantityBefore - item.quantity;
          } else {
            quantityAfter = quantityBefore + item.quantity;
          }

          inv.availableStock = quantityAfter;
          await this.warehouseInvRepo.save(inv, manager);

          await this.ledgerRepo.insert(
            {
              slipId: slip.id,
              slipItemId: item.id,
              shopId: slip.shopId,
              warehouseId: warehouse.id,
              sku: item.sku,
              type: slip.type,
              quantity: item.quantity,
              quantityBefore,
              quantityAfter,
            },
            manager,
          );
        }

        slip.status = InventorySlipStatus.APPROVED;
        slip.processedAt = new Date();
        await this.slipRepo.save(slip, manager);
      } else {
        slip.status = InventorySlipStatus.REJECTED;
        slip.processedAt = new Date();
        await this.slipRepo.save(slip, manager);
      }

      const auditPrefix = shopId === null ? 'admin.inventory.slip' : 'inventory.slip';
      this.audit.info({
        action: `${auditPrefix}.${action}`,
        outcome: 'success',
        actorId,
        resourceType: 'inventory_slip',
        resourceId: slip.id,
        meta: {
          shopId: slip.shopId,
          code: slip.code,
          type: slip.type,
          itemCount: items.length,
        },
      });

      // Notify slip creator about the decision
      if (action === 'approve') {
        this.notify.notifySlipApproved({
          slipCode: slip.code,
          slipId: slip.id,
          createdByUserId: slip.createdByUserId,
        }).catch(() => {});
      } else {
        this.notify.notifySlipRejected({
          slipCode: slip.code,
          slipId: slip.id,
          createdByUserId: slip.createdByUserId,
        }).catch(() => {});
      }

      return {
        message:
          action === 'approve'
            ? 'Inventory slip approved and stock updated'
            : 'Inventory slip rejected',
        data: this.toView(slip, items),
      };
    });
  }

  toView(s: InventorySlip, items: InventorySlipItem[]) {
    return {
      id: s.id,
      code: s.code,
      shopId: s.shopId,
      type: s.type,
      status: s.status,
      warehouseCode: s.warehouseCode,
      locationNote: s.locationNote,
      createdByUserId: s.createdByUserId,
      processedAt: s.processedAt,
      createdAt: s.createdAt,
      items: items.map((item) => ({
        id: item.id,
        sku: item.sku,
        quantity: item.quantity,
        unitCost: item.unitCost != null ? Number(item.unitCost) : null,
      })),
    };
  }

  private assertUniqueSkus(items: CreateSlipItemInput[]) {
    const seen = new Set<string>();
    for (const line of items) {
      if (seen.has(line.sku)) throw new InventorySlipDuplicateSkuException();
      seen.add(line.sku);
    }
  }

  private generateSlipCode(): string {
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const suffix = randomBytes(2).toString('hex').toUpperCase();
    return `PN-${day}-${suffix}`;
  }

  private async assertEligibleShop(actorId: string, actorRoles: UserRole[]) {
    const allowed =
      this.rbac.can(actorRoles, Permission.ADD_INVENTORY) ||
      this.rbac.can(actorRoles, Permission.VIEW_INVENTORY) ||
      this.rbac.can(actorRoles, Permission.EDIT_INVENTORY);
    if (!allowed) throw new ShopNotEligibleException('No inventory access');

    return this.shopsService.resolveShopForInventoryActor(actorId);
  }
}
