import { InventorySlipStatus } from '../../common/constants/inventory-slip-status';
import { InventorySlipType } from '../../common/constants/inventory-slip-type';
import { InventoryTransferStatus } from '../../common/constants/inventory-transfer-status';
import { UserRole } from '../../common/constants/user-role';
import {
  ForbiddenActionException,
  InventorySlipAlreadyProcessedException,
  InventoryTransferReceiveMismatchException,
} from '../../common/errors/domain.exceptions';
import { FakeLockDb } from '../../common/testing/fake-lock-db';
import { InventorySlip } from './entities/inventory-slip.entity';
import { InventoryTransfer } from './entities/inventory-transfer.entity';
import { InventorySlipService } from './inventory-slip.service';
import { InventoryTransferService } from './inventory-transfer.service';

const WH = [UserRole.WAREHOUSE];
const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
const notify = {
  notifySlipPending: jest.fn().mockResolvedValue(undefined),
  notifySlipApproved: jest.fn().mockResolvedValue(undefined),
  notifySlipRejected: jest.fn().mockResolvedValue(undefined),
  notifyTransferPending: jest.fn().mockResolvedValue(undefined),
  notifyTransferApproved: jest.fn().mockResolvedValue(undefined),
  notifyTransferReceived: jest.fn().mockResolvedValue(undefined),
};

/** Warehouse stock keyed by `${warehouseId}:${variantId}`, shared by both suites. */
function makeStock(initial: Record<string, number>) {
  const stock = { ...initial };
  const warehouseInvRepo = {
    findOrCreateForUpdate: jest.fn(async (wid: string, vid: string) => ({
      id: `${wid}:${vid}`,
      warehouseId: wid,
      variantId: vid,
      availableStock: stock[`${wid}:${vid}`] ?? 0,
    })),
    save: jest.fn(async (inv: { id: string; availableStock: number }) => {
      stock[inv.id] = inv.availableStock;
      return inv;
    }),
  };
  return { stock, warehouseInvRepo };
}

describe('P2: inventory slip locking', () => {
  function setup(status = InventorySlipStatus.PENDING) {
    const db = new FakeLockDb();
    db.seed(InventorySlip, {
      id: 'slip-1',
      code: 'PN-1',
      shopId: 'shop-1',
      type: InventorySlipType.IN,
      status,
      warehouseCode: 'KHO',
      createdByUserId: 'u1',
      processedAt: null,
    });
    const { stock, warehouseInvRepo } = makeStock({ 'wh-1:v1': 10 });
    const ledger: Array<{ slipItemId: string }> = [];
    const ledgerRepo = {
      insert: jest.fn(async (d: { slipItemId: string }) => {
        ledger.push(d);
        return d;
      }),
      existsForSlip: jest.fn(async () => ledger.length > 0),
    };
    const slipRepo = {
      save: jest.fn(async (s: never, m: { save: (e: unknown, r: unknown) => Promise<unknown> }) =>
        m.save(InventorySlip, s),
      ),
    };
    const itemRepo = {
      findBySlipIdWithManager: jest.fn(async () => [
        { id: 'item-1', slipId: 'slip-1', sku: 'SKU-A', quantity: 5 },
      ]),
    };
    const service = new InventorySlipService(
      slipRepo as never,
      itemRepo as never,
      { findByShopAndSku: jest.fn(async () => ({ id: 'v1' })) } as never,
      {
        findByShopAndCode: jest.fn(async () => ({ id: 'wh-1', shopId: 'shop-1' })),
      } as never,
      warehouseInvRepo as never,
      ledgerRepo as never,
      { resolveStaffBoundShopId: jest.fn().mockResolvedValue(null) } as never, // N1: platform staff, nothing bound
      { can: jest.fn(() => true) } as never,
      audit as never,
      notify as never,
      db as never,
    );
    return { db, service, stock, ledger };
  }

  it('two concurrent approvals apply the stock exactly once', async () => {
    const { service, stock, ledger, db } = setup();
    const results = await Promise.allSettled([
      service.approve('a1', WH, 'slip-1'),
      service.approve('a2', WH, 'slip-1'),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as
      | PromiseRejectedResult
      | undefined;
    expect(rejected?.reason).toBeInstanceOf(
      InventorySlipAlreadyProcessedException,
    );
    expect(stock['wh-1:v1']).toBe(15);
    expect(ledger).toHaveLength(1);
    expect(db.get<{ status: string }>(InventorySlip, 'slip-1').status).toBe(
      InventorySlipStatus.APPROVED,
    );
    expect(db.reads.every((r) => r.lock === 'pessimistic_write')).toBe(true);
  });

  it('approve vs reject: only one terminal state wins', async () => {
    const { service, stock, db } = setup();
    const [a, r] = await Promise.allSettled([
      service.approve('a1', WH, 'slip-1'),
      service.reject('a2', WH, 'slip-1'),
    ]);
    expect([a.status, r.status].sort()).toEqual(['fulfilled', 'rejected']);
    const final = db.get<{ status: string }>(InventorySlip, 'slip-1').status;
    expect(stock['wh-1:v1']).toBe(final === 'APPROVED' ? 15 : 10);
  });

  it('refuses to re-apply a PENDING slip that already has ledger rows', async () => {
    const { service, stock, ledger } = setup();
    ledger.push({ slipItemId: 'item-1' });
    await expect(service.approve('a1', WH, 'slip-1')).rejects.toBeInstanceOf(
      InventorySlipAlreadyProcessedException,
    );
    expect(stock['wh-1:v1']).toBe(10);
  });
});

describe('P2/P3: inventory transfer locking and receive validation', () => {
  function setup(
    status = InventoryTransferStatus.IN_TRANSIT,
    destHasSku = true,
    lines: Array<{ id: string; sku: string; quantity: number }> = [
      { id: 'item-1', sku: 'SKU-A', quantity: 10 },
    ],
  ) {
    const db = new FakeLockDb();
    db.seed(InventoryTransfer, {
      id: 'tf-1',
      code: 'TF-1',
      fromWarehouseId: 'wh-a',
      toWarehouseId: 'wh-b',
      status,
      createdByUserId: 'u1',
      approvedByUserId: null,
      shippingNote: null,
    });
    const { stock, warehouseInvRepo } = makeStock({
      'wh-a:va': 50,
      'wh-b:vb': 0,
    });
    const ledger: Array<{ type: string; slipItemId: string; quantity: number }> = [];
    const items = lines.map((l) => ({ transferId: 'tf-1', receivedQuantity: 0, ...l }));
    const transferRepo = {
      findById: jest.fn((id: string) => db.read(InventoryTransfer, id)),
      findItemsByTransferId: jest.fn(async () => items.map((i) => ({ ...i }))),
    };
    const warehouseRepo = {
      findById: jest.fn(async (id: string) =>
        id === 'wh-a'
          ? { id: 'wh-a', shopId: 'shop-1' }
          : id === 'wh-b'
            ? { id: 'wh-b', shopId: 'shop-2' }
            : null,
      ),
    };
    const variantRepo = {
      findByShopAndSku: jest.fn(async (shopId: string) => {
        if (shopId === 'shop-1') return { id: 'va' };
        return destHasSku ? { id: 'vb' } : null;
      }),
    };
    const ledgerRepo = {
      insert: jest.fn(async (d: { type: string; slipItemId: string; quantity: number }) => {
        ledger.push(d);
        return d;
      }),
    };
    const service = new InventoryTransferService(
      transferRepo as never,
      warehouseRepo as never,
      warehouseInvRepo as never,
      variantRepo as never,
      ledgerRepo as never,
      db as never,
      audit as never,
      notify as never,
      { resolveStaffBoundShopId: jest.fn().mockResolvedValue(null) } as never, // N1: platform staff, nothing bound
    );
    return { db, service, stock, ledger, ledgerRepo, warehouseInvRepo, transferRepo, variantRepo };
  }
  const full = { items: [{ sku: 'SKU-A', receivedQuantity: 10 }] };

  it('two concurrent receives credit the destination once', async () => {
    const { service, stock, ledger } = setup();
    const results = await Promise.allSettled([
      service.receive('r1', WH, 'tf-1', full),
      service.receive('r2', WH, 'tf-1', full),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(stock['wh-b:vb']).toBe(10);
    expect(ledger.filter((l) => l.type === 'TRANSFER_IN')).toHaveLength(1);
  });

  it('two concurrent approvals deduct the source once', async () => {
    const { service, stock, ledger } = setup(InventoryTransferStatus.PENDING);
    const results = await Promise.allSettled([
      service.approve('a1', WH, 'tf-1'),
      service.approve('a2', WH, 'tf-1'),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(stock['wh-a:va']).toBe(40);
    expect(ledger.filter((l) => l.type === 'TRANSFER_OUT')).toHaveLength(1);
  });

  it('cancel vs approve cannot both succeed', async () => {
    const { service, stock, db } = setup(InventoryTransferStatus.PENDING);
    const [ap, ca] = await Promise.allSettled([
      service.approve('a1', WH, 'tf-1'),
      service.cancel('a2', WH, 'tf-1'),
    ]);
    expect([ap.status, ca.status].sort()).toEqual(['fulfilled', 'rejected']);
    const status = db.get<{ status: string }>(InventoryTransfer, 'tf-1').status;
    expect(status).toBe(
      ap.status === 'fulfilled' ? 'IN_TRANSIT' : 'CANCELLED',
    );
    expect(stock['wh-a:va']).toBe(ap.status === 'fulfilled' ? 40 : 50);
  });

  it('IN_TRANSIT transfers cannot be cancelled', async () => {
    const { service } = setup();
    await expect(service.cancel('a', WH, 'tf-1')).rejects.toBeInstanceOf(
      ForbiddenActionException,
    );
  });

  it('P3: short receive is rejected and nothing is applied', async () => {
    const { service, stock, ledger, db } = setup();
    await expect(
      service.receive('r1', WH, 'tf-1', {
        items: [{ sku: 'SKU-A', receivedQuantity: 8 }],
      }),
    ).rejects.toBeInstanceOf(InventoryTransferReceiveMismatchException);
    expect(stock['wh-b:vb']).toBe(0);
    expect(ledger).toHaveLength(0);
    expect(db.get<{ status: string }>(InventoryTransfer, 'tf-1').status).toBe(
      'IN_TRANSIT',
    );
  });

  it('P3: omitted SKU counts as zero received and is rejected', async () => {
    const { service, stock } = setup();
    await expect(
      service.receive('r1', WH, 'tf-1', { items: [] }),
    ).rejects.toBeInstanceOf(InventoryTransferReceiveMismatchException);
    expect(stock['wh-b:vb']).toBe(0);
  });

  it('P3: destination SKU missing is rejected with nothing applied', async () => {
    const { service, stock, ledger } = setup(
      InventoryTransferStatus.IN_TRANSIT,
      false,
    );
    const err = await service.receive('r1', WH, 'tf-1', full).catch((e) => e);
    expect(err).toBeInstanceOf(InventoryTransferReceiveMismatchException);
    expect(err.getResponse().error.details.lines[0].reason).toBe(
      'DESTINATION_SKU_MISSING',
    );
    expect(stock['wh-b:vb']).toBe(0);
    expect(ledger).toHaveLength(0);
  });

  it('P3: exact receive still works; over-receipt cannot create stock', async () => {
    const { service, stock } = setup();
    await service.receive('r1', WH, 'tf-1', {
      items: [{ sku: 'SKU-A', receivedQuantity: 25 }],
    });
    expect(stock['wh-b:vb']).toBe(10);
  });
  it('B-1: duplicate-SKU lines cannot hide a shortage (5+3 shipped, 5 declared)', async () => {
    const { service, stock, ledger, db } = setup(
      InventoryTransferStatus.IN_TRANSIT,
      true,
      [
        { id: 'i1', sku: 'SKU-A', quantity: 5 },
        { id: 'i2', sku: 'SKU-A', quantity: 3 },
      ],
    );
    const err = await service
      .receive('r1', WH, 'tf-1', { items: [{ sku: 'SKU-A', receivedQuantity: 5 }] })
      .catch((e) => e);
    expect(err).toBeInstanceOf(InventoryTransferReceiveMismatchException);
    expect(err.getResponse().error.details.lines).toEqual([
      { sku: 'SKU-A', shipped: 8, received: 5, reason: 'SHORT' },
    ]);
    expect(stock['wh-b:vb']).toBe(0);
    expect(ledger).toHaveLength(0);
    expect(db.get<{ status: string }>(InventoryTransfer, 'tf-1').status).toBe(
      'IN_TRANSIT',
    );
  });

  it('B-1: duplicate-SKU lines are received when the full sum is declared', async () => {
    const { service, stock, ledger } = setup(InventoryTransferStatus.IN_TRANSIT, true, [
      { id: 'i1', sku: 'SKU-A', quantity: 5 },
      { id: 'i2', sku: 'SKU-A', quantity: 3 },
    ]);
    await service.receive('r1', WH, 'tf-1', {
      items: [{ sku: 'SKU-A', receivedQuantity: 8 }],
    });
    expect(stock['wh-b:vb']).toBe(8);
    expect(ledger).toHaveLength(2);
  });

  it('B-1: the same SKU split across declared lines is summed', async () => {
    const { service, stock } = setup(InventoryTransferStatus.IN_TRANSIT, true, [
      { id: 'i1', sku: 'SKU-A', quantity: 5 },
      { id: 'i2', sku: 'SKU-A', quantity: 3 },
    ]);
    await service.receive('r1', WH, 'tf-1', {
      items: [
        { sku: 'SKU-A', receivedQuantity: 5 },
        { sku: 'SKU-A', receivedQuantity: 3 },
      ],
    });
    expect(stock['wh-b:vb']).toBe(8);
  });

  it('deadlock avoidance: stock rows are locked in SKU order whatever the item order', async () => {
    const s = setup(InventoryTransferStatus.PENDING, true, [
      { id: 'i1', sku: 'SKU-Z', quantity: 1 },
      { id: 'i2', sku: 'SKU-B', quantity: 1 },
      { id: 'i3', sku: 'SKU-M', quantity: 1 },
    ]);
    const order: string[] = [];
    s.warehouseInvRepo.findOrCreateForUpdate.mockImplementation(
      async (wid: string, vid: string) => {
        order.push(vid);
        return { id: `${wid}:${vid}`, warehouseId: wid, variantId: vid, availableStock: 50 };
      },
    );
    await s.service.approve('a1', WH, 'tf-1');
    expect(order).toHaveLength(3);
    // variantRepo mock maps every SKU to 'va'; assert via ledger sku order
    expect(
      (s.ledgerRepo.insert.mock.calls as unknown as Array<[{ sku: string }]>).map((c) => c[0].sku),
    ).toEqual(['SKU-B', 'SKU-M', 'SKU-Z']);
  });


  it('N42: receive resolves and credits destination SKUs in SKU order (items stored B, A)', async () => {
    const s = setup(InventoryTransferStatus.IN_TRANSIT, true, [
      { id: 'i1', sku: 'SKU-B', quantity: 2 },
      { id: 'i2', sku: 'SKU-A', quantity: 3 },
    ]);
    await s.service.receive('r1', WH, 'tf-1', {
      items: [
        { sku: 'SKU-B', receivedQuantity: 2 },
        { sku: 'SKU-A', receivedQuantity: 3 },
      ],
    });
    const looked = s.variantRepo.findByShopAndSku.mock.calls
      .filter((c: unknown[]) => c[0] === 'shop-2')
      .map((c: unknown[]) => c[1]);
    expect(looked).toEqual(['SKU-A', 'SKU-B']);
    expect(
      (s.ledgerRepo.insert.mock.calls as unknown as Array<[{ sku: string; type: string }]>)
        .filter((c) => c[0].type === 'TRANSFER_IN')
        .map((c) => c[0].sku),
    ).toEqual(['SKU-A', 'SKU-B']);
  });

  it('N45: lines of the same SKU are applied in a stable id order', async () => {
    const s = setup(InventoryTransferStatus.PENDING, true, [
      { id: 'i9', sku: 'SKU-A', quantity: 1 },
      { id: 'i1', sku: 'SKU-A', quantity: 1 },
      { id: 'i5', sku: 'SKU-A', quantity: 1 },
    ]);
    await s.service.approve('a1', WH, 'tf-1');
    expect(
      (s.ledgerRepo.insert.mock.calls as unknown as Array<[{ slipItemId: string }]>).map(
        (c) => c[0].slipItemId,
      ),
    ).toEqual(['i1', 'i5', 'i9']);
  });
});
