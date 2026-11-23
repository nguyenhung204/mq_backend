import { InventoryTransferStatus } from '../../common/constants/inventory-transfer-status';
import { UserRole } from '../../common/constants/user-role';
import {
  ForbiddenActionException,
  InsufficientStockException,
  InventorySlipNotFoundException,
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
  const shopsService = { resolveShopForInventoryActor: jest.fn(), resolveStaffBoundShopId: jest.fn().mockResolvedValue(null) };

  const service = new InventoryTransferService(
    transferRepo as never,
    warehouseRepo as never,
    warehouseInvRepo as never,
    variantRepo as never,
    ledgerRepo as never,
    dataSource as never,
    audit as never,
    { notifyTransferPending: jest.fn().mockResolvedValue(undefined), notifyTransferApproved: jest.fn().mockResolvedValue(undefined), notifyTransferReceived: jest.fn().mockResolvedValue(undefined) } as never, // notify
    shopsService as never,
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

    it('retries with a fresh code on a transfer code collision (max 3)', async () => {
      const collision = () =>
        Object.assign(new Error('dup'), {
          driverError: {
            code: '23505',
            table: 'inventory_transfers',
            detail: 'Key (code)=(TF-X) already exists.',
          },
        });
      transferRepo.insert
        .mockRejectedValueOnce(collision())
        .mockImplementationOnce(async (d: Record<string, unknown>) => ({ id: 'tf-1', ...d }));
      await service.create('actor-1', [UserRole.WAREHOUSE], {
        fromWarehouseId: 'wh-a',
        toWarehouseId: 'wh-b',
        items: [{ sku: 'SKU-A', quantity: 10 }],
      });
      const codes = transferRepo.insert.mock.calls.map((c) => c[0].code);
      expect(codes).toHaveLength(2);
      expect(codes[0]).toMatch(/^TF-\d{8}-[0-9A-F]{8}$/);
      expect(codes[1]).not.toBe(codes[0]);

      transferRepo.insert.mockReset();
      transferRepo.insert.mockRejectedValue(collision());
      await expect(
        service.create('actor-1', [UserRole.WAREHOUSE], {
          fromWarehouseId: 'wh-a',
          toWarehouseId: 'wh-b',
          items: [{ sku: 'SKU-A', quantity: 10 }],
        }),
      ).rejects.toThrow('dup');
      expect(transferRepo.insert).toHaveBeenCalledTimes(3);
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
        const manager = {
          save: jest.fn(async (_e: unknown, t: unknown) => t),
          findOne: jest.fn().mockResolvedValue({ ...pendingTransfer }),
        };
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
        const manager = {
          save: jest.fn(async (_e: unknown, t: unknown) => t),
          findOne: jest.fn().mockResolvedValue({ ...inTransitTransfer }),
        };
        return fn(manager);
      });
      transferRepo.findItemsByTransferId.mockResolvedValue(items);

      const result = await service.receive('receiver-1', [UserRole.WAREHOUSE], 'tf-1', {
        items: [{ sku: 'SKU-A', receivedQuantity: 10 }],
      });

      expect(result.data.status).toBe(InventoryTransferStatus.RECEIVED);
      expect(warehouseInvRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ availableStock: 15 }),
        expect.anything(),
      );
      expect(ledgerRepo.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'TRANSFER_IN',
          quantity: 10,
          quantityBefore: 5,
          quantityAfter: 15,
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
      dataSource.transaction.mockImplementation(async (fn: (m: unknown) => Promise<unknown>) =>
        fn({
          findOne: jest.fn().mockResolvedValue({
            id: 'tf-1',
            code: 'TF-20260731-ABCD',
            status: InventoryTransferStatus.PENDING,
          }),
          save: jest.fn(async (_e: unknown, t: unknown) => t),
        }),
      );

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

  // ─── A4: shop ownership for SHOP-scoped callers (SELLER) ─────

  describe('shop ownership (A4)', () => {
    const SELLER = [UserRole.SELLER];
    const warehouseA2 = { id: 'wh-a2', shopId: 'shop-1', code: 'KHO-2', countryCode: 'VN' };
    const transferOf = (over: Record<string, unknown>) => ({
      id: 'tf-1',
      code: 'TF-1',
      fromWarehouseId: 'wh-a',
      toWarehouseId: 'wh-a2',
      status: InventoryTransferStatus.PENDING,
      createdByUserId: 'u',
      ...over,
    });

    beforeEach(() => {
      shopsService.resolveShopForInventoryActor.mockResolvedValue({ id: 'shop-1' });
      const base = warehouseRepo.findById.getMockImplementation()!;
      warehouseRepo.findById.mockImplementation(async (id: string) =>
        id === 'wh-a2' ? { ...warehouseA2 } : base(id),
      );
      transferRepo.findItemsByTransferId.mockResolvedValue([]);
    });

    it('seller can create a transfer between own-shop warehouses', async () => {
      const r = await service.create('seller-1', SELLER, {
        fromWarehouseId: 'wh-a',
        toWarehouseId: 'wh-a2',
        items: [{ sku: 'SKU-A', quantity: 1 }],
      });
      expect(r.data.status).toBe(InventoryTransferStatus.PENDING);
    });

    it('seller cannot create a transfer into another shop warehouse', async () => {
      await expect(
        service.create('seller-1', SELLER, {
          fromWarehouseId: 'wh-a',
          toWarehouseId: 'wh-b',
          items: [{ sku: 'SKU-A', quantity: 1 }],
        }),
      ).rejects.toBeInstanceOf(WarehouseNotFoundException);
      expect(transferRepo.insert).not.toHaveBeenCalled();
    });

    it('seller cannot create a transfer out of another shop warehouse', async () => {
      await expect(
        service.create('seller-1', SELLER, {
          fromWarehouseId: 'wh-b',
          toWarehouseId: 'wh-a',
          items: [{ sku: 'SKU-A', quantity: 1 }],
        }),
      ).rejects.toBeInstanceOf(WarehouseNotFoundException);
    });

    it('seller cannot approve or cancel a transfer sourced from another shop', async () => {
      transferRepo.findById.mockResolvedValue(
        transferOf({ fromWarehouseId: 'wh-b', toWarehouseId: 'wh-a' }),
      );
      await expect(
        service.approve('seller-1', SELLER, 'tf-1'),
      ).rejects.toBeInstanceOf(InventorySlipNotFoundException);
      await expect(
        service.cancel('seller-1', SELLER, 'tf-1'),
      ).rejects.toBeInstanceOf(InventorySlipNotFoundException);
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('seller cannot receive a transfer destined for another shop', async () => {
      transferRepo.findById.mockResolvedValue(
        transferOf({
          fromWarehouseId: 'wh-a',
          toWarehouseId: 'wh-b',
          status: InventoryTransferStatus.IN_TRANSIT,
        }),
      );
      await expect(
        service.receive('seller-1', SELLER, 'tf-1', { items: [] }),
      ).rejects.toBeInstanceOf(InventorySlipNotFoundException);
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('seller cannot read a transfer touching only other shops', async () => {
      transferRepo.findById.mockResolvedValue(
        transferOf({ fromWarehouseId: 'wh-b', toWarehouseId: 'wh-b' }),
      );
      await expect(
        service.getById('seller-1', SELLER, 'tf-1'),
      ).rejects.toBeInstanceOf(InventorySlipNotFoundException);
    });

    it('seller can read own transfer; ALL scope can read any', async () => {
      transferRepo.findById.mockResolvedValue(transferOf({}));
      await expect(
        service.getById('seller-1', SELLER, 'tf-1'),
      ).resolves.toBeDefined();
      transferRepo.findById.mockResolvedValue(
        transferOf({ fromWarehouseId: 'wh-b', toWarehouseId: 'wh-b' }),
      );
      await expect(
        service.getById('wh-user', [UserRole.WAREHOUSE], 'tf-1'),
      ).resolves.toBeDefined();
    });

    it('list is filtered to the seller shop; ALL scope is unfiltered', async () => {
      transferRepo.list.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
      await service.list('seller-1', SELLER, { page: 1, pageSize: 20 });
      expect(transferRepo.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ shopId: 'shop-1' }),
      );
      await service.list('wh-user', [UserRole.WAREHOUSE], { page: 1, pageSize: 20 });
      expect(transferRepo.list).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ shopId: expect.anything() }),
      );
    });
  });
});
