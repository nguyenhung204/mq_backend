import { InventorySlipStatus } from '../../common/constants/inventory-slip-status';
import { InventorySlipType } from '../../common/constants/inventory-slip-type';
import { UserRole } from '../../common/constants/user-role';
import {
  InsufficientStockException,
  InventorySlipAlreadyProcessedException,
  InventorySlipDuplicateSkuException,
  InventorySlipNotFoundException,
  VariantNotFoundException,
  WarehouseNotFoundException,
} from '../../common/errors/domain.exceptions';
import { InventorySlipService } from './inventory-slip.service';

describe('InventorySlipService', () => {
  const slipRepo = {
    insert: jest.fn(),
    save: jest.fn(async (s: unknown) => s),
    findByIdAndShop: jest.fn(),
    list: jest.fn(),
  };
  const itemRepo = {
    insertMany: jest.fn(),
    findBySlipId: jest.fn(),
    findBySlipIds: jest.fn(),
    findBySlipIdWithManager: jest.fn(),
  };
  const variantRepo = {
    findByShopAndSku: jest.fn(),
    findByShopAndSkuForUpdate: jest.fn(),
    save: jest.fn(async (v: unknown) => v),
  };
  const warehouseRepo = {
    findByShopAndCode: jest.fn(),
  };
  const warehouseInvRepo = {
    findOrCreateForUpdate: jest.fn(),
    save: jest.fn(async (inv: unknown) => inv),
  };
  const ledgerRepo = {
    insert: jest.fn(),
    existsForSlip: jest.fn().mockResolvedValue(false),
  };
  const shopsService = {
    resolveShopForInventoryActor: jest.fn(),
    resolveShopForInventory: jest.fn(),
  };
  const rbac = {
    can: jest.fn().mockReturnValue(true),
  };
  const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

  // Mock DataSource with transaction support
  const dataSource = {
    transaction: jest.fn(async (fn: (manager: unknown) => Promise<unknown>) => {
      const manager = {
        findOne: jest.fn(),
        getRepository: jest.fn(),
      };
      return fn(manager);
    }),
  };

  const service = new InventorySlipService(
    slipRepo as never,
    itemRepo as never,
    variantRepo as never,
    warehouseRepo as never,
    warehouseInvRepo as never,
    ledgerRepo as never,
    shopsService as never,
    rbac as never,
    audit as never,
    { notifySlipPending: jest.fn().mockResolvedValue(undefined), notifySlipApproved: jest.fn().mockResolvedValue(undefined), notifySlipRejected: jest.fn().mockResolvedValue(undefined) } as never, // notify
    dataSource as never,
  );

  const shop = { id: 'shop-1', ownerId: 'seller-1' };

  beforeEach(() => {
    jest.clearAllMocks();
    shopsService.resolveShopForInventoryActor.mockResolvedValue(shop);
    shopsService.resolveShopForInventory.mockResolvedValue(shop);
    rbac.can.mockReturnValue(true);
    warehouseRepo.findByShopAndCode.mockResolvedValue({
      id: 'wh-1',
      shopId: 'shop-1',
      code: 'KHO-TEST',
    });
    warehouseInvRepo.findOrCreateForUpdate.mockImplementation(
      async (_wid: string, _vid: string) => ({
        id: 'inv-1',
        warehouseId: 'wh-1',
        variantId: _vid,
        availableStock: 10,
      }),
    );
  });

  // ─── CREATE SLIP ───────────────────────────────────────────────

  describe('create', () => {
    it('creates PENDING slip with items', async () => {
      variantRepo.findByShopAndSku.mockResolvedValue({ id: 'v1', sku: 'SKU-A' });
      slipRepo.insert.mockResolvedValue({
        id: 'slip-1',
        code: 'PN-20260730-ABCD',
        shopId: 'shop-1',
        type: InventorySlipType.IN,
        status: InventorySlipStatus.PENDING,
        warehouseCode: null,
        locationNote: null,
        createdByUserId: 'seller-1',
        processedAt: null,
        createdAt: new Date(),
      });
      itemRepo.insertMany.mockResolvedValue([
        { id: 'item-1', slipId: 'slip-1', sku: 'SKU-A', quantity: 10, unitCost: '5.00' },
      ]);

      const result = await service.create('seller-1', [UserRole.SELLER], {
        type: InventorySlipType.IN,
        items: [{ sku: 'SKU-A', quantity: 10 }],
        warehouseCode: 'KHO-TEST',
      });

      expect(result.data.status).toBe(InventorySlipStatus.PENDING);
      expect(result.data.items).toHaveLength(1);
      expect(slipRepo.insert).toHaveBeenCalledWith(
        expect.objectContaining({ shopId: 'shop-1', type: InventorySlipType.IN }),
      );
      expect(audit.info).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'inventory.slip.create' }),
      );
    });

    it('rejects duplicate SKU within same slip', async () => {
      await expect(
        service.create('seller-1', [UserRole.SELLER], {
          type: InventorySlipType.IN,
          items: [
            { sku: 'SKU-A', quantity: 5 },
            { sku: 'SKU-A', quantity: 3 },
          ],
          warehouseCode: 'KHO-TEST',
        }),
      ).rejects.toBeInstanceOf(InventorySlipDuplicateSkuException);
    });

    it('rejects when variant SKU does not exist in shop', async () => {
      variantRepo.findByShopAndSku.mockResolvedValue(null);

      await expect(
        service.create('seller-1', [UserRole.SELLER], {
          type: InventorySlipType.IN,
          items: [{ sku: 'NONEXISTENT', quantity: 5 }],
          warehouseCode: 'KHO-TEST',
        }),
      ).rejects.toBeInstanceOf(VariantNotFoundException);
    });

    it('rejects when warehouse code not found', async () => {
      variantRepo.findByShopAndSku.mockResolvedValue({ id: 'v1', sku: 'SKU-A' });
      warehouseRepo.findByShopAndCode.mockResolvedValue(null);

      await expect(
        service.create('seller-1', [UserRole.SELLER], {
          type: InventorySlipType.IN,
          items: [{ sku: 'SKU-A', quantity: 5 }],
          warehouseCode: 'BAD-CODE',
        }),
      ).rejects.toBeInstanceOf(WarehouseNotFoundException);
    });
  });

  // ─── APPROVE SLIP (ALL-OR-NOTHING) ────────────────────────────

  describe('approve (processInternal)', () => {
    const pendingSlip = {
      id: 'slip-1',
      code: 'PN-20260730-ABCD',
      shopId: 'shop-1',
      type: InventorySlipType.IN,
      status: InventorySlipStatus.PENDING,
      warehouseCode: 'KHO-TEST',
      locationNote: null,
      createdByUserId: 'seller-1',
      processedAt: null,
      createdAt: new Date(),
    };

    it('approve IN slip increases availableStock and writes ledger for each item', async () => {
      const variant = { id: 'v1', shopId: 'shop-1', sku: 'SKU-A', availableStock: 10 };
      const items = [
        { id: 'item-1', slipId: 'slip-1', sku: 'SKU-A', quantity: 5, unitCost: '3.00' },
      ];

      dataSource.transaction.mockImplementation(async (fn) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({ ...pendingSlip }),
        };
        // Mock the internal calls that happen during transaction
        itemRepo.findBySlipIdWithManager.mockResolvedValue(items);
        variantRepo.findByShopAndSku.mockResolvedValue({ ...variant });
        warehouseInvRepo.findOrCreateForUpdate.mockResolvedValue({
          id: 'inv-1',
          availableStock: 10,
        });

        return fn(manager);
      });

      const result = await service.approve('seller-1', [UserRole.SELLER], 'slip-1');

      expect(result.data.status).toBe(InventorySlipStatus.APPROVED);
      expect(warehouseInvRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ availableStock: 15 }),
        expect.anything(),
      );
      expect(ledgerRepo.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          slipId: 'slip-1',
          slipItemId: 'item-1',
          sku: 'SKU-A',
          type: InventorySlipType.IN,
          quantity: 5,
          quantityBefore: 10,
          quantityAfter: 15,
        }),
        expect.anything(),
      );
    });

    it('approve ADJUST_OUT decreases stock when sufficient', async () => {
      const variant = { id: 'v1', shopId: 'shop-1', sku: 'SKU-A', availableStock: 20 };
      const items = [
        { id: 'item-1', slipId: 'slip-1', sku: 'SKU-A', quantity: 8, unitCost: null },
      ];

      const adjustOutSlip = { ...pendingSlip, type: InventorySlipType.ADJUST_OUT };

      dataSource.transaction.mockImplementation(async (fn) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({ ...adjustOutSlip }),
        };
        itemRepo.findBySlipIdWithManager.mockResolvedValue(items);
        variantRepo.findByShopAndSku.mockResolvedValue({ ...variant });
        warehouseInvRepo.findOrCreateForUpdate.mockResolvedValue({
          id: 'inv-1',
          availableStock: 20,
        });
        return fn(manager);
      });

      const result = await service.approve('seller-1', [UserRole.SELLER], 'slip-1');

      expect(result.data.status).toBe(InventorySlipStatus.APPROVED);
      expect(warehouseInvRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ availableStock: 12 }),
        expect.anything(),
      );
      expect(ledgerRepo.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          quantityBefore: 20,
          quantityAfter: 12,
        }),
        expect.anything(),
      );
    });

    it('ADJUST_OUT rejects when insufficient stock (rollback entire slip)', async () => {
      const variant = { id: 'v1', shopId: 'shop-1', sku: 'SKU-A', availableStock: 3 };
      const items = [
        { id: 'item-1', slipId: 'slip-1', sku: 'SKU-A', quantity: 10, unitCost: null },
      ];

      const adjustOutSlip = { ...pendingSlip, type: InventorySlipType.ADJUST_OUT };

      dataSource.transaction.mockImplementation(async (fn) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({ ...adjustOutSlip }),
        };
        itemRepo.findBySlipIdWithManager.mockResolvedValue(items);
        variantRepo.findByShopAndSku.mockResolvedValue({ ...variant });
        warehouseInvRepo.findOrCreateForUpdate.mockResolvedValue({
          id: 'inv-1',
          availableStock: 3,
        });
        return fn(manager);
      });

      await expect(
        service.approve('seller-1', [UserRole.SELLER], 'slip-1'),
      ).rejects.toBeInstanceOf(InsufficientStockException);

      // Stock should NOT have been saved (transaction rolls back)
      expect(slipRepo.save).not.toHaveBeenCalled();
    });

    it('approve multi-item slip writes ledger for each item (all-or-nothing)', async () => {
      const variantA = { id: 'vA', shopId: 'shop-1', sku: 'SKU-A', availableStock: 5 };
      const variantB = { id: 'vB', shopId: 'shop-1', sku: 'SKU-B', availableStock: 0 };
      const items = [
        { id: 'item-1', slipId: 'slip-1', sku: 'SKU-A', quantity: 10, unitCost: '2.00' },
        { id: 'item-2', slipId: 'slip-1', sku: 'SKU-B', quantity: 20, unitCost: '1.50' },
      ];

      dataSource.transaction.mockImplementation(async (fn) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({ ...pendingSlip }),
        };
        itemRepo.findBySlipIdWithManager.mockResolvedValue(items);
        variantRepo.findByShopAndSku
          .mockResolvedValueOnce({ ...variantA })
          .mockResolvedValueOnce({ ...variantB });
        warehouseInvRepo.findOrCreateForUpdate
          .mockResolvedValueOnce({ id: 'inv-a', availableStock: 5 })
          .mockResolvedValueOnce({ id: 'inv-b', availableStock: 0 });
        return fn(manager);
      });

      const result = await service.approve('seller-1', [UserRole.SELLER], 'slip-1');

      expect(result.data.status).toBe(InventorySlipStatus.APPROVED);
      expect(ledgerRepo.insert).toHaveBeenCalledTimes(2);
      expect(ledgerRepo.insert).toHaveBeenCalledWith(
        expect.objectContaining({ sku: 'SKU-A', quantityBefore: 5, quantityAfter: 15 }),
        expect.anything(),
      );
      expect(ledgerRepo.insert).toHaveBeenCalledWith(
        expect.objectContaining({ sku: 'SKU-B', quantityBefore: 0, quantityAfter: 20 }),
        expect.anything(),
      );
    });

    it('rejects approve on already processed slip (APPROVED)', async () => {
      dataSource.transaction.mockImplementation(async (fn) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...pendingSlip,
            status: InventorySlipStatus.APPROVED,
          }),
        };
        return fn(manager);
      });

      await expect(
        service.approve('seller-1', [UserRole.SELLER], 'slip-1'),
      ).rejects.toBeInstanceOf(InventorySlipAlreadyProcessedException);
    });

    it('rejects approve on already REJECTED slip', async () => {
      dataSource.transaction.mockImplementation(async (fn) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...pendingSlip,
            status: InventorySlipStatus.REJECTED,
          }),
        };
        return fn(manager);
      });

      await expect(
        service.approve('seller-1', [UserRole.SELLER], 'slip-1'),
      ).rejects.toBeInstanceOf(InventorySlipAlreadyProcessedException);
    });

    it('rejects when slip not found', async () => {
      dataSource.transaction.mockImplementation(async (fn) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue(null),
        };
        return fn(manager);
      });

      await expect(
        service.approve('seller-1', [UserRole.SELLER], 'slip-1'),
      ).rejects.toBeInstanceOf(InventorySlipNotFoundException);
    });

    it('processAsAdmin with a shopId only finds the slip inside that shop; without one it is unconfined', async () => {
      const wheres: unknown[] = [];
      dataSource.transaction.mockImplementation(async (fn) => {
        const manager = {
          findOne: jest.fn(async (_e: unknown, opts: { where: unknown }) => {
            wheres.push(opts.where);
            return null;
          }),
        };
        return fn(manager);
      });
      await expect(
        service.processAsAdmin('seller-b', 'slip-1', 'approve', 'shop-b'),
      ).rejects.toBeInstanceOf(InventorySlipNotFoundException);
      await expect(
        service.processAsAdmin('admin-1', 'slip-1', 'approve'),
      ).rejects.toBeInstanceOf(InventorySlipNotFoundException);
      expect(wheres).toEqual([
        { id: 'slip-1', shopId: 'shop-b' },
        { id: 'slip-1' },
      ]);
    });
  });

  // ─── REJECT SLIP ──────────────────────────────────────────────

  describe('reject', () => {
    it('reject does not change stock or write ledger', async () => {
      const pendingSlip = {
        id: 'slip-1',
        code: 'PN-20260730-ABCD',
        shopId: 'shop-1',
        type: InventorySlipType.IN,
        status: InventorySlipStatus.PENDING,
        warehouseCode: null,
        locationNote: null,
        createdByUserId: 'seller-1',
        processedAt: null,
        createdAt: new Date(),
      };

      dataSource.transaction.mockImplementation(async (fn) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({ ...pendingSlip }),
        };
        itemRepo.findBySlipIdWithManager.mockResolvedValue([
          { id: 'item-1', slipId: 'slip-1', sku: 'SKU-A', quantity: 10, unitCost: null },
        ]);
        return fn(manager);
      });

      const result = await service.reject('seller-1', [UserRole.SELLER], 'slip-1');

      expect(result.data.status).toBe(InventorySlipStatus.REJECTED);
      expect(warehouseInvRepo.save).not.toHaveBeenCalled();
      expect(ledgerRepo.insert).not.toHaveBeenCalled();
    });
  });

});
