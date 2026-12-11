import { Injectable } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { InventoryTransferStatus } from '../../common/constants/inventory-transfer-status';
import { InventorySlipType } from '../../common/constants/inventory-slip-type';
import { Permission, PermissionScope } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import {
  ForbiddenActionException,
  InsufficientStockException,
  InventoryTransferReceiveMismatchException,
  InventorySlipNotFoundException,
  TransferReceiveMismatchLine,
  VariantNotFoundException,
  WarehouseNotFoundException,
} from '../../common/errors/domain.exceptions';
import { isUniqueViolationOn } from '../../common/db/unique-violation';
import { toPaginatedData } from '../../common/pagination';
import { resolvePermissionScope } from '../../common/rbac/role-permission.matrix';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { InventoryTransfer } from './entities/inventory-transfer.entity';
import { InventoryTransferItem } from './entities/inventory-transfer-item.entity';
import { InventoryTransferRepository, ListTransfersFilter } from './inventory-transfer.repository';
import { StockLedgerRepository } from './stock-ledger.repository';
import { VariantRepository } from './variant.repository';
import { WarehouseInventoryRepository } from './warehouse-inventory.repository';
import { WarehouseRepository } from './warehouse.repository';
import { InventoryNotifyService } from './inventory-notify.service';
import { ShopsService } from '../shops/shops.service';

export interface CreateTransferInput {
  fromWarehouseId: string;
  toWarehouseId: string;
  items: Array<{ sku: string; quantity: number }>;
  shippingNote?: string | null;
}

export interface ReceiveTransferInput {
  items: Array<{ sku: string; receivedQuantity: number }>;
  note?: string | null;
}

@Injectable()
export class InventoryTransferService {
  constructor(
    private readonly transferRepo: InventoryTransferRepository,
    private readonly warehouseRepo: WarehouseRepository,
    private readonly warehouseInvRepo: WarehouseInventoryRepository,
    private readonly variantRepo: VariantRepository,
    private readonly ledgerRepo: StockLedgerRepository,
    private readonly dataSource: DataSource,
    private readonly audit: AuditLogger,
    private readonly notify: InventoryNotifyService,
    private readonly shopsService: ShopsService,
  ) {}

  async create(
    actorId: string,
    actorRoles: UserRole[],
    input: CreateTransferInput,
  ) {
    this.assertSyncPermission(actorRoles);

    if (input.fromWarehouseId === input.toWarehouseId) {
      throw new ForbiddenActionException('Cannot transfer to the same warehouse');
    }

    const fromWh = await this.warehouseRepo.findById(input.fromWarehouseId);
    if (!fromWh) throw new WarehouseNotFoundException();
    const toWh = await this.warehouseRepo.findById(input.toWarehouseId);
    if (!toWh) throw new WarehouseNotFoundException();

    // A4: non-ALL callers may only move stock between their own shop's warehouses.
    const callerShopId = await this.callerShopId(actorId, actorRoles);
    if (
      callerShopId &&
      (fromWh.shopId !== callerShopId || toWh.shopId !== callerShopId)
    ) {
      throw new WarehouseNotFoundException();
    }

    // Validate SKUs exist and source warehouse has enough stock
    for (const line of input.items) {
      const variant = await this.variantRepo.findByShopAndSku(fromWh.shopId, line.sku);
      if (!variant) throw new VariantNotFoundException();

      const inv = await this.warehouseInvRepo.findByWarehouseAndVariant(
        fromWh.id,
        variant.id,
      );
      if (!inv || inv.availableStock < line.quantity) {
        throw new InsufficientStockException();
      }
    }

    const transfer = await this.insertWithCodeRetry({
      fromWarehouseId: input.fromWarehouseId,
      toWarehouseId: input.toWarehouseId,
      status: InventoryTransferStatus.PENDING,
      createdByUserId: actorId,
      shippingNote: input.shippingNote?.trim() || null,
    });

    const items = await this.transferRepo.insertItems(
      input.items.map((line) => ({
        transferId: transfer.id,
        sku: line.sku,
        quantity: line.quantity,
        receivedQuantity: 0,
      })),
    );

    this.audit.info({
      action: 'inventory.transfer.create',
      outcome: 'success',
      actorId,
      resourceType: 'inventory_transfer',
      resourceId: transfer.id,
      meta: {
        code: transfer.code,
        from: input.fromWarehouseId,
        to: input.toWarehouseId,
        itemCount: items.length,
      },
    });

    // Notify approvers about new pending transfer
    this.notify.notifyTransferPending({
      shopId: fromWh.shopId,
      transferCode: transfer.code,
      transferId: transfer.id,
      createdByUserId: actorId,
    }).catch(() => {});

    return {
      message: 'Transfer created successfully',
      data: this.toView(transfer, items),
    };
  }

  async list(
    actorId: string,
    actorRoles: UserRole[],
    filter: ListTransfersFilter,
  ) {
    this.assertSyncPermission(actorRoles);
    const shopId = await this.callerShopId(actorId, actorRoles);
    const result = await this.transferRepo.list(
      shopId ? { ...filter, shopId } : filter,
    );
    const views = await Promise.all(
      result.items.map(async (t) => {
        const items = await this.transferRepo.findItemsByTransferId(t.id);
        return this.toView(t, items);
      }),
    );
    return {
      message: 'Transfers retrieved successfully',
      data: toPaginatedData(views, result.total, {
        page: result.page,
        pageSize: result.pageSize,
      }),
    };
  }

  async getById(actorId: string, actorRoles: UserRole[], transferId: string) {
    this.assertSyncPermission(actorRoles);
    const transfer = await this.findOrFail(transferId);
    await this.assertTransferAccess(actorId, actorRoles, transfer, 'either');
    const items = await this.transferRepo.findItemsByTransferId(transfer.id);
    return {
      message: 'Transfer retrieved successfully',
      data: this.toView(transfer, items),
    };
  }

  /**
   * Approve: deduct stock from source warehouse, status → IN_TRANSIT.
   * Writes ledger (TRANSFER_OUT) for each item.
   */
  async approve(actorId: string, actorRoles: UserRole[], transferId: string) {
    this.assertSyncPermission(actorRoles);
    const unlocked = await this.findOrFail(transferId);
    await this.assertTransferAccess(actorId, actorRoles, unlocked, 'from');
    if (unlocked.status !== InventoryTransferStatus.PENDING) {
      throw new ForbiddenActionException('Transfer is not pending');
    }

    const fromWh = await this.warehouseRepo.findById(unlocked.fromWarehouseId);
    if (!fromWh) throw new WarehouseNotFoundException();

    // P2: lock the row and re-check status so two approvals cannot both deduct.
    const done = await this.dataSource.transaction(async (manager) => {
      const transfer = await this.lockTransfer(manager, transferId);
      if (transfer.status !== InventoryTransferStatus.PENDING) {
        throw new ForbiddenActionException('Transfer is not pending');
      }
      // Lock warehouse rows in a stable (SKU) order so two transfers sharing
      // SKUs cannot deadlock.
      const items = sortBySku(
        await this.transferRepo.findItemsByTransferId(transfer.id, manager),
      );

      for (const item of items) {
        const variant = await this.variantRepo.findByShopAndSku(
          fromWh.shopId,
          item.sku,
          manager,
        );
        if (!variant) throw new VariantNotFoundException();

        const inv = await this.warehouseInvRepo.findOrCreateForUpdate(
          fromWh.id,
          variant.id,
          manager,
        );

        if (inv.availableStock < item.quantity) {
          throw new InsufficientStockException();
        }

        const before = inv.availableStock;
        inv.availableStock = before - item.quantity;
        await this.warehouseInvRepo.save(inv, manager);

        await this.ledgerRepo.insert(
          {
            slipId: transfer.id,
            slipItemId: item.id,
            shopId: fromWh.shopId,
            warehouseId: fromWh.id,
            sku: item.sku,
            type: 'TRANSFER_OUT' as InventorySlipType,
            quantity: item.quantity,
            quantityBefore: before,
            quantityAfter: inv.availableStock,
          },
          manager,
        );
      }

      transfer.status = InventoryTransferStatus.IN_TRANSIT;
      transfer.approvedByUserId = actorId;
      transfer.processedAt = new Date();
      return manager.save(InventoryTransfer, transfer);
    });

    this.audit.info({
      action: 'inventory.transfer.approve',
      outcome: 'success',
      actorId,
      resourceType: 'inventory_transfer',
      resourceId: done.id,
      meta: { code: done.code },
    });

    // Notify creator + warehouse staff about approved transfer
    this.notify.notifyTransferApproved({
      shopId: fromWh.shopId,
      transferCode: done.code,
      transferId: done.id,
      createdByUserId: done.createdByUserId,
    }).catch(() => {});

    const items = await this.transferRepo.findItemsByTransferId(done.id);
    return {
      message: 'Transfer approved — stock deducted from source warehouse',
      data: this.toView(done, items),
    };
  }

  /**
   * Receive: add stock to destination warehouse, status → RECEIVED.
   * Writes ledger (TRANSFER_IN) for each item.
   */
  async receive(
    actorId: string,
    actorRoles: UserRole[],
    transferId: string,
    input: ReceiveTransferInput,
  ) {
    this.assertSyncPermission(actorRoles);
    const unlocked = await this.findOrFail(transferId);
    await this.assertTransferAccess(actorId, actorRoles, unlocked, 'to');
    if (unlocked.status !== InventoryTransferStatus.IN_TRANSIT) {
      throw new ForbiddenActionException('Transfer is not in transit');
    }

    const toWh = await this.warehouseRepo.findById(unlocked.toWarehouseId);
    if (!toWh) throw new WarehouseNotFoundException();

    // Sum per SKU (the DTO rejects duplicates; this is defence in depth for
    // direct callers).
    const receivedMap = new Map<string, number>();
    for (const i of input.items) {
      receivedMap.set(i.sku, (receivedMap.get(i.sku) ?? 0) + i.receivedQuantity);
    }

    // P2: lock the row and re-check status so a transfer is received once.
    const done = await this.dataSource.transaction(async (manager) => {
      const transfer = await this.lockTransfer(manager, transferId);
      if (transfer.status !== InventoryTransferStatus.IN_TRANSIT) {
        throw new ForbiddenActionException('Transfer is not in transit');
      }
      const items = sortBySku(
        await this.transferRepo.findItemsByTransferId(transfer.id, manager),
      );

      // P3: validate EVERY SKU before applying anything. The source was
      // already debited at approve, so a short or unmatched line would
      // silently destroy stock. Shipped is summed per SKU so two lines of the
      // same SKU cannot hide a shortage behind one declared quantity (B-1).
      const shippedBySku = new Map<string, number>();
      for (const item of items) {
        shippedBySku.set(
          item.sku,
          (shippedBySku.get(item.sku) ?? 0) + item.quantity,
        );
      }
      const mismatches: TransferReceiveMismatchLine[] = [];
      const variants = new Map<string, { id: string }>();
      for (const [sku, shipped] of shippedBySku) {
        const received = receivedMap.get(sku) ?? 0;
        if (received < shipped) {
          mismatches.push({ sku, shipped, received, reason: 'SHORT' });
          continue;
        }
        const variant = await this.variantRepo.findByShopAndSku(
          toWh.shopId,
          sku,
          manager,
        );
        if (!variant) {
          mismatches.push({
            sku,
            shipped,
            received,
            reason: 'DESTINATION_SKU_MISSING',
          });
          continue;
        }
        variants.set(sku, variant);
      }
      if (mismatches.length > 0) {
        throw new InventoryTransferReceiveMismatchException(mismatches);
      }

      for (const item of items) {
        // Over-receipt cannot create stock: credit exactly what was shipped.
        item.receivedQuantity = item.quantity;
        const inv = await this.warehouseInvRepo.findOrCreateForUpdate(
          toWh.id,
          variants.get(item.sku)!.id,
          manager,
        );

        const before = inv.availableStock;
        inv.availableStock = before + item.receivedQuantity;
        await this.warehouseInvRepo.save(inv, manager);

        await this.ledgerRepo.insert(
          {
            slipId: transfer.id,
            slipItemId: item.id,
            shopId: toWh.shopId,
            warehouseId: toWh.id,
            sku: item.sku,
            type: 'TRANSFER_IN' as InventorySlipType,
            quantity: item.receivedQuantity,
            quantityBefore: before,
            quantityAfter: inv.availableStock,
          },
          manager,
        );
      }

      await manager.save(InventoryTransferItem, items);

      transfer.status = InventoryTransferStatus.RECEIVED;
      transfer.receivedByUserId = actorId;
      transfer.receivedAt = new Date();
      if (input.note) {
        transfer.shippingNote = [transfer.shippingNote, `[Receive] ${input.note}`]
          .filter(Boolean)
          .join(' | ');
      }
      return manager.save(InventoryTransfer, transfer);
    });

    this.audit.info({
      action: 'inventory.transfer.receive',
      outcome: 'success',
      actorId,
      resourceType: 'inventory_transfer',
      resourceId: done.id,
      meta: { code: done.code },
    });

    // Notify creator + approver about received transfer
    this.notify.notifyTransferReceived({
      transferCode: done.code,
      transferId: done.id,
      createdByUserId: done.createdByUserId,
      approvedByUserId: done.approvedByUserId,
      receivedByUserId: actorId,
    }).catch(() => {});

    const items = await this.transferRepo.findItemsByTransferId(done.id);
    return {
      message: 'Transfer received — stock added to destination warehouse',
      data: this.toView(done, items),
    };
  }

  async cancel(actorId: string, actorRoles: UserRole[], transferId: string) {
    this.assertSyncPermission(actorRoles);
    const unlocked = await this.findOrFail(transferId);
    await this.assertTransferAccess(actorId, actorRoles, unlocked, 'from');
    if (unlocked.status !== InventoryTransferStatus.PENDING) {
      throw new ForbiddenActionException('Only PENDING transfers can be cancelled');
    }

    // P2: cancel vs approve race — only one may win.
    const done = await this.dataSource.transaction(async (manager) => {
      const transfer = await this.lockTransfer(manager, transferId);
      if (transfer.status !== InventoryTransferStatus.PENDING) {
        throw new ForbiddenActionException('Only PENDING transfers can be cancelled');
      }
      transfer.status = InventoryTransferStatus.CANCELLED;
      return manager.save(InventoryTransfer, transfer);
    });

    this.audit.info({
      action: 'inventory.transfer.cancel',
      outcome: 'success',
      actorId,
      resourceType: 'inventory_transfer',
      resourceId: done.id,
      meta: { code: done.code },
    });

    const items = await this.transferRepo.findItemsByTransferId(done.id);
    return {
      message: 'Transfer cancelled',
      data: this.toView(done, items),
    };
  }

  private toView(transfer: InventoryTransfer, items: InventoryTransferItem[]) {
    return {
      id: transfer.id,
      code: transfer.code,
      fromWarehouseId: transfer.fromWarehouseId,
      toWarehouseId: transfer.toWarehouseId,
      status: transfer.status,
      shippingNote: transfer.shippingNote,
      createdByUserId: transfer.createdByUserId,
      approvedByUserId: transfer.approvedByUserId,
      receivedByUserId: transfer.receivedByUserId,
      processedAt: transfer.processedAt,
      receivedAt: transfer.receivedAt,
      createdAt: transfer.createdAt,
      items: items.map((i) => ({
        id: i.id,
        sku: i.sku,
        quantity: i.quantity,
        receivedQuantity: i.receivedQuantity,
      })),
    };
  }

  private async lockTransfer(
    manager: EntityManager,
    id: string,
  ): Promise<InventoryTransfer> {
    const locked = await manager.findOne(InventoryTransfer, {
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
    if (!locked) throw new InventorySlipNotFoundException();
    return locked;
  }

  private async findOrFail(id: string): Promise<InventoryTransfer> {
    const transfer = await this.transferRepo.findById(id);
    if (!transfer) {
      throw new InventorySlipNotFoundException();
    }
    return transfer;
  }

  /** null = platform-wide ALL scope (no shop restriction); otherwise the caller's own shop id (N1: also a staff account bound to a shop). */
  private async callerShopId(
    actorId: string,
    roles: UserRole[],
  ): Promise<string | null> {
    if (
      resolvePermissionScope(roles, Permission.SYNC_INVENTORY) ===
      PermissionScope.ALL
    ) {
      return this.shopsService.resolveStaffBoundShopId(actorId, roles);
    }
    const shop = await this.shopsService.resolveShopForInventoryActor(actorId);
    return shop.id;
  }

  /** Foreign transfers look like "not found" (no id enumeration). */
  private async assertTransferAccess(
    actorId: string,
    roles: UserRole[],
    transfer: InventoryTransfer,
    side: 'from' | 'to' | 'either',
  ): Promise<void> {
    const shopId = await this.callerShopId(actorId, roles);
    if (!shopId) return;
    const [fromWh, toWh] = await Promise.all([
      this.warehouseRepo.findById(transfer.fromWarehouseId),
      this.warehouseRepo.findById(transfer.toWarehouseId),
    ]);
    const fromOk = fromWh?.shopId === shopId;
    const toOk = toWh?.shopId === shopId;
    const ok =
      side === 'from' ? fromOk : side === 'to' ? toOk : fromOk || toOk;
    if (!ok) throw new InventorySlipNotFoundException();
  }

  private assertSyncPermission(roles: UserRole[]): void {
    const scope = resolvePermissionScope(roles, Permission.SYNC_INVENTORY);
    if (scope === PermissionScope.NONE) {
      throw new ForbiddenActionException('No sync inventory permission');
    }
  }

  /** Unique violation on the code -> fresh code, max 3 attempts (same as orders). */
  private async insertWithCodeRetry(
    data: Partial<InventoryTransfer>,
  ): Promise<InventoryTransfer> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.transferRepo.insert({
          ...data,
          code: this.generateCode(),
        });
      } catch (err) {
        if (
          !isUniqueViolationOn(err, 'inventory_transfers', 'code') ||
          attempt >= 3
        ) {
          throw err;
        }
      }
    }
  }

  private generateCode(): string {
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const suffix = randomBytes(4).toString('hex').toUpperCase();
    return `TF-${day}-${suffix}`;
  }
}

function sortBySku<T extends { sku: string; id?: string }>(items: T[]): T[] {
  return [...items].sort(
    (a, b) =>
      (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0) ||
      String(a.id ?? '').localeCompare(String(b.id ?? '')),
  );
}
