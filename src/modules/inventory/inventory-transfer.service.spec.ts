import { InventoryTransferStatus } from '../../common/constants/inventory-transfer-status';
import { UserRole } from '../../common/constants/user-role';
import {
  ForbiddenActionException,
  InsufficientStockException,
  VariantNotFoundException,
  WarehouseNotFoundException,
} from '../../common/errors/domain.exceptions';
import { InventoryTransferService } from './inventory-transfer.service';

describe('InventoryTransferService', () => {
  const transferRepo = {
    insert: jest.fn(),
    save: jest.fn(async (t: unknown) => t),
    findById: jest.fn(),
    list: jest.fn(),
    insertItems: jest.fn(),
    findItemsByTransferId: jest.fn(),
    saveItems: jest.fn(),
  };
  const warehouseRepo = {
    findById: jest.fn(),
  };
  const warehouseInvRepo = {
    findByWarehouseAndVariant: jest.fn(),
    findOrCreateForUpdate: jest.fn(),
    save: jest.fn(async (inv: unknown) => inv),
  };
  const variantRepo = {
    findByShopAndSku: jest.fn(),
    findByShopAndSkuForUpdate: jest.fn(),
    save: jest.fn(async (v: unknown) => v),
  };
  const ledgerRepo = {
    insert: jest.fn(),
  };
  const dataSource = {
    transaction: jest.fn(),
  };
  const audit = { info: jest.fn(), error: jest.fn() };

  const service = new InventoryTransferService(
    transferRepo as never,
    warehouseRepo as never,
    warehouseInvRepo as never,
    variantRepo as never,
    ledgerRepo as never,
    dataSource as never,
    audit as never,
    { notifyTransferPending: jest.fn().mockResolvedValue(undefined), notifyTransferApproved: jest.fn().mockResolvedValue(undefined), notifyTransferReceived: jest.fn().mockResolvedValue(undefined) } as never, // notify
  );

  const warehouseA = { id: 'wh-a', shopId: 'shop-1', code: 'KHO-HN', countryCode: 'VN' };
  const warehouseB = { id: 'wh-b', shopId: 'shop-2', code: 'KHO-TW', countryCode: 'TW' };

  beforeEach(() => {
    jest.clearAllMocks();
    warehouseRepo.findById
      .mockImplementation(async (id: string) => {
        if (id === 'wh-a') return { ...warehouseA };
        if (id === 'wh-b') return { ...warehouseB };
        return null;
      });
    variantRepo.findByShopAndSku.mockResolvedValue({
      id: 'v1', shopId: 'shop-1', sku: 'SKU-A', availableStock: 50,
    });
    warehouseInvRepo.findByWarehouseAndVariant.mockResolvedValue({
      id: 'inv-1',
      warehouseId: 'wh-a',
      variantId: 'v1',
      availableStock: 50,
    });
    warehouseInvRepo.findOrCreateForUpdate.mockImplementation(
      async (_wid: string, _vid: string) => ({
        id: 'inv-lock',
        warehouseId: _wid,
        variantId: _vid,
        availableStock: 50,
      }),
    );
    transferRepo.insert.mockImplementation(async (d: Record<string, unknown>) => ({
      id: 'tf-1', ...d,
    }));
    transferRepo.insertItems.mockImplementation(async (items: unknown[]) =>
      (items as Record<string, unknown>[]).map((i, idx) => ({ id: `item-${idx}`, ...i })),
    );
  });

  // ─── CREATE ──────────────────────────────────────────────────

  describe('create', () => {
    it('creates PENDING transfer with items', async () => {
      const result = await service.create('actor-1', [UserRole.WAREHOUSE], {
        fromWarehouseId: 'wh-a',
        toWarehouseId: 'wh-b',
        items: [{ sku: 'SKU-A', quantity: 10 }],
      });

      expect(result.data.status).toBe(InventoryTransferStatus.PENDING);
      expect(result.data.fromWarehouseId).toBe('wh-a');
      expect(result.data.toWarehouseId).toBe('wh-b');
      expect(result.data.items).toHaveLength(1);
      expect(transferRepo.insert).toHaveBeenCalled();
      expect(audit.info).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'inventory.transfer.create' }),
      );
    });

    it('rejects transfer to same warehouse', async () => {
      await expect(
        service.create('actor-1', [UserRole.WAREHOUSE], {
          fromWarehouseId: 'wh-a',
          toWarehouseId: 'wh-a',
          items: [{ sku: 'SKU-A', quantity: 5 }],
        }),
      ).rejects.toBeInstanceOf(ForbiddenActionException);
    });

    it('rejects when source warehouse not found', async () => {
      warehouseRepo.findById.mockResolvedValue(null);

      await expect(
        service.create('actor-1', [UserRole.WAREHOUSE], {
          fromWarehouseId: 'bad-id',
          toWarehouseId: 'wh-b',
          items: [{ sku: 'SKU-A', quantity: 5 }],
        }),
      ).rejects.toBeInstanceOf(WarehouseNotFoundException);
    });

    it('rejects when SKU not found in source shop', async () => {
      variantRepo.findByShopAndSku.mockResolvedValue(null);

      await expect(
        service.create('actor-1', [UserRole.WAREHOUSE], {
          fromWarehouseId: 'wh-a',
          toWarehouseId: 'wh-b',
          items: [{ sku: 'MISSING', quantity: 5 }],
        }),
      ).rejects.toBeInstanceOf(VariantNotFoundException);
    });

    it('rejects when insufficient stock in source', async () => {
      variantRepo.findByShopAndSku.mockResolvedValue({
        id: 'v1', shopId: 'shop-1', sku: 'SKU-A', availableStock: 3,
      });
      warehouseInvRepo.findByWarehouseAndVariant.mockResolvedValue({
        availableStock: 3,
      });

      await expect(
        service.create('actor-1', [UserRole.WAREHOUSE], {
          fromWarehouseId: 'wh-a',
          toWarehouseId: 'wh-b',
          items: [{ sku: 'SKU-A', quantity: 10 }],
        }),
      ).rejects.toBeInstanceOf(InsufficientStockException);
    });

    it('rejects when actor has no SYNC_INVENTORY permission', async () => {
      await expect(
        service.create('actor-1', [UserRole.BUYER], {
          fromWarehouseId: 'wh-a',
          toWarehouseId: 'wh-b',
          items: [{ sku: 'SKU-A', quantity: 5 }],
        }),
      ).rejects.toBeInstanceOf(ForbiddenActionException);
    });
  });

  // ─── APPROVE ─────────────────────────────────────────────────

  describe('approve', () => {
    const pendingTransfer = {
      id: 'tf-1',
      code: 'TF-20260731-ABCD',
      fromWarehouseId: 'wh-a',
      toWarehouseId: 'wh-b',
      status: InventoryTransferStatus.PENDING,
      createdByUserId: 'actor-1',
      approvedByUserId: null,
      processedAt: null,
    };

    it('deducts stock from source and transitions to IN_TRANSIT', async () => {
      transferRepo.findById.mockResolvedValue({ ...pendingTransfer });
      const variant = { id: 'v1', shopId: 'shop-1', sku: 'SKU-A', availableStock: 50 };
      const items = [{ id: 'item-1', sku: 'SKU-A', quantity: 10 }];

      dataSource.transaction.mockImplementation(async (fn: (m: unknown) => Promise<unknown>) => {
        transferRepo.findItemsByTransferId.mockResolvedValue(items);
        variantRepo.findByShopAndSku.mockResolvedValue({ ...variant });
        warehouseInvRepo.findOrCreateForUpdate.mockResolvedValue({
          availableStock: 50,
        });
        const manager = { save: jest.fn() };
        return fn(manager);
      });
      transferRepo.findItemsByTransferId.mockResolvedValue(items);

      const result = await service.approve('approver-1', [UserRole.WAREHOUSE], 'tf-1');

      expect(result.data.status).toBe(InventoryTransferStatus.IN_TRANSIT);
      expect(warehouseInvRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ availableStock: 40 }),
        expect.anything(),
      );
      expect(ledgerRepo.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'TRANSFER_OUT',
          quantity: 10,
          quantityBefore: 50,
          quantityAfter: 40,
        }),
        expect.anything(),
      );
      expect(audit.info).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'inventory.transfer.approve' }),
      );
    });

    it('rejects approve on non-PENDING transfer', async () => {
      transferRepo.findById.mockResolvedValue({
        ...pendingTransfer,
        status: InventoryTransferStatus.IN_TRANSIT,
      });

      await expect(
        service.approve('approver-1', [UserRole.WAREHOUSE], 'tf-1'),
      ).rejects.toBeInstanceOf(ForbiddenActionException);
    });
  });

  // ─── RECEIVE ─────────────────────────────────────────────────

  describe('receive', () => {
    const inTransitTransfer = {
      id: 'tf-1',
      code: 'TF-20260731-ABCD',
      fromWarehouseId: 'wh-a',
      toWarehouseId: 'wh-b',
      status: InventoryTransferStatus.IN_TRANSIT,
      createdByUserId: 'actor-1',
      approvedByUserId: 'approver-1',
      receivedByUserId: null,
      receivedAt: null,
      shippingNote: null,
    };

    it('adds stock to destination and transitions to RECEIVED', async () => {
      transferRepo.findById.mockResolvedValue({ ...inTransitTransfer });
      const variant = { id: 'v2', shopId: 'shop-2', sku: 'SKU-A', availableStock: 5 };
      const items = [{ id: 'item-1', transferId: 'tf-1', sku: 'SKU-A', quantity: 10, receivedQuantity: 0 }];

      dataSource.transaction.mockImplementation(async (fn: (m: unknown) => Promise<unknown>) => {
        transferRepo.findItemsByTransferId.mockResolvedValue(items);
        variantRepo.findByShopAndSku.mockResolvedValue({ ...variant });
        warehouseInvRepo.findOrCreateForUpdate.mockResolvedValue({
          availableStock: 5,
        });
        const manager = { save: jest.fn() };
        return fn(manager);
      });
      transferRepo.findItemsByTransferId.mockResolvedValue(items);

      const result = await service.receive('receiver-1', [UserRole.WAREHOUSE], 'tf-1', {
        items: [{ sku: 'SKU-A', receivedQuantity: 8 }],
      });

      expect(result.data.status).toBe(InventoryTransferStatus.RECEIVED);
      expect(warehouseInvRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ availableStock: 13 }),
        expect.anything(),
      );
      expect(ledgerRepo.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'TRANSFER_IN',
          quantity: 8,
          quantityBefore: 5,
          quantityAfter: 13,
        }),
        expect.anything(),
      );
      expect(audit.info).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'inventory.transfer.receive' }),
      );
    });

    it('rejects receive on non-IN_TRANSIT transfer', async () => {
      transferRepo.findById.mockResolvedValue({
        ...inTransitTransfer,
        status: InventoryTransferStatus.PENDING,
      });

      await expect(
        service.receive('receiver-1', [UserRole.WAREHOUSE], 'tf-1', {
          items: [{ sku: 'SKU-A', receivedQuantity: 5 }],
        }),
      ).rejects.toBeInstanceOf(ForbiddenActionException);
    });
  });

  // ─── CANCEL ──────────────────────────────────────────────────

  describe('cancel', () => {
    it('cancels PENDING transfer without stock changes', async () => {
      transferRepo.findById.mockResolvedValue({
        id: 'tf-1',
        code: 'TF-20260731-ABCD',
        status: InventoryTransferStatus.PENDING,
      });
      transferRepo.findItemsByTransferId.mockResolvedValue([]);

      const result = await service.cancel('actor-1', [UserRole.WAREHOUSE], 'tf-1');

      expect(result.data.status).toBe(InventoryTransferStatus.CANCELLED);
      expect(ledgerRepo.insert).not.toHaveBeenCalled();
      expect(audit.info).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'inventory.transfer.cancel' }),
      );
    });

    it('rejects cancel on IN_TRANSIT transfer', async () => {
      transferRepo.findById.mockResolvedValue({
        id: 'tf-1',
        status: InventoryTransferStatus.IN_TRANSIT,
      });

      await expect(
        service.cancel('actor-1', [UserRole.WAREHOUSE], 'tf-1'),
      ).rejects.toBeInstanceOf(ForbiddenActionException);
    });
  });
});
