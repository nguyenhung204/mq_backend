import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { UserRole } from '../../../common/constants/user-role';
import { dropScratchDb, openScratchDb, scratchSchemaOf } from '../../../common/testing/scratch-db';
import { InventorySlipItem } from '../../inventory/entities/inventory-slip-item.entity';
import { InventorySlip } from '../../inventory/entities/inventory-slip.entity';
import { InventoryTransferItem } from '../../inventory/entities/inventory-transfer-item.entity';
import { InventoryTransfer } from '../../inventory/entities/inventory-transfer.entity';
import { Variant } from '../../inventory/entities/variant.entity';
import { Warehouse } from '../../inventory/entities/warehouse.entity';
import { InventorySlipItemRepository } from '../../inventory/inventory-slip-item.repository';
import { InventorySlipService } from '../../inventory/inventory-slip.service';
import { InventoryTransferRepository } from '../../inventory/inventory-transfer.repository';
import { InventoryTransferService } from '../../inventory/inventory-transfer.service';
import { VariantRepository } from '../../inventory/variant.repository';
import { WarehouseRepository } from '../../inventory/warehouse.repository';
import { User } from '../../users/entities/user.entity';
import { OrderCancelService } from '../cancel/order-cancel.service';
import { OrderItem } from '../entities/order-item.entity';
import { OrderStatusHistory } from '../entities/order-status-history.entity';
import { Order } from '../entities/order.entity';
import { RmaRequest } from '../entities/rma-request.entity';
import { RmaRepository } from '../rma/rma.repository';
import { RmaService } from '../rma/rma.service';
import { OrderStatusService } from '../status/order-status.service';
import { OrderItemRepository } from './order-item.repository';
import { OrderRepository } from './order.repository';

/**
 * A request must never need a second DB connection while its transaction holds one: with the pool full of requests that all
 * wait for that second connection, the backend stops answering for good. A pool of ONE connection shows it with one call.
 */
(process.env.TEST_DB_URL ? describe : describe.skip)('a transaction uses only its own DB connection (real DB, pool of 1)', () => {
  jest.setTimeout(60000);
  const entities = [
    User, Order, OrderItem, OrderStatusHistory, RmaRequest,
    Warehouse, Variant, InventorySlip, InventorySlipItem, InventoryTransfer, InventoryTransferItem,
  ];
  let base: DataSource;
  let ds: DataSource;

  beforeAll(async () => {
    base = await openScratchDb('t_one_conn', { entities, synchronize: true });
    const schema = scratchSchemaOf(base) as string;
    ds = new DataSource({
      type: 'postgres', url: process.env.TEST_DB_URL, schema, entities,
      extra: { max: 1, connectionTimeoutMillis: 3000, options: `-c search_path=${schema},public` },
    });
    await ds.initialize();
  });
  afterAll(async () => {
    await ds?.destroy();
    await dropScratchDb(base, 't_one_conn');
  });

  /** every method resolves to undefined */
  const stub = (own: Record<string, unknown> = {}): never => {
    const made: Record<string, unknown> = { ...own };
    return new Proxy(made, {
      get: (t, k: string) => (k === 'then' ? undefined : (t[k] ??= jest.fn().mockResolvedValue(undefined))),
    }) as never;
  };

  async function order(status: string): Promise<Order> {
    const id = randomUUID();
    await ds.getRepository(Order).insert({
      id, code: id.slice(0, 8), regionCode: 'TW', buyerId: randomUUID(), shopId: randomUUID(), status,
      paymentMethod: 'BANK_TRANSFER', subtotal: '1.00', shippingFee: '0.00', total: '1.00', currency: 'TWD', shippingAddress: { fullName: 'x' },
    } as never);
    return ds.getRepository(Order).findOneByOrFail({ id });
  }
  const orderRepo = () => new OrderRepository(ds.getRepository(Order));
  const itemRepo = () => new OrderItemRepository(ds.getRepository(OrderItem));

  it('auto-cancel of an unpaid order', async () => {
    const o = await order('PENDING');
    const svc = new OrderCancelService(ds, orderRepo(), itemRepo(), stub(), stub(), stub(), stub(), stub(), stub(), stub(), stub(), stub());
    (svc as any).notifyCancelled = async () => {};
    await expect(svc.cancelExpiredPending(o.id, 'unpaid')).resolves.toBe(true);
  });

  it('marking an order delivered', async () => {
    const o = await order('SHIPPED');
    const svc = new OrderStatusService(
      ds, orderRepo(), itemRepo(), stub(), stub(), stub({ toDetailView: async () => ({}) }),
      stub({ requirePermission: () => {}, requireReviewScope: () => {}, hasReviewScope: () => true }), stub(), stub(), stub({ emit: () => true }),
    );
    await svc.updateStatus(randomUUID(), [UserRole.SUPER_ADMIN], o.id, 'DELIVERED' as never);
    expect((await ds.getRepository(Order).findOneByOrFail({ id: o.id })).status).toBe('DELIVERED');
  });

  async function stockSetup() {
    const shopId = randomUUID();
    const from = await ds.getRepository(Warehouse).save({ shopId, code: 'A', countryCode: 'TW' } as never) as unknown as Warehouse;
    const to = await ds.getRepository(Warehouse).save({ shopId, code: 'B', countryCode: 'TW' } as never) as unknown as Warehouse;
    await ds.getRepository(Variant).insert({ shopId, productId: randomUUID(), sku: 'S', sellingPrice: '1.00' } as never);
    return { shopId, from, to };
  }
  const inventory = () => stub({ findOrCreateForUpdate: async () => ({ availableStock: 5 }) });

  it('approving a stock slip', async () => {
    const { shopId } = await stockSetup();
    const slip = await ds.getRepository(InventorySlip).save({
      shopId, code: 'SL', type: 'ADJUST_IN', status: 'PENDING', warehouseCode: 'A', createdByUserId: randomUUID(),
    } as never) as unknown as InventorySlip;
    await ds.getRepository(InventorySlipItem).insert({ slipId: slip.id, sku: 'S', quantity: 1 } as never);
    const svc = new InventorySlipService(
      stub({ save: async (row: InventorySlip, m: EntityManager) => m.save(InventorySlip, row) }),
      new InventorySlipItemRepository(ds.getRepository(InventorySlipItem)),
      new VariantRepository(ds.getRepository(Variant)), new WarehouseRepository(ds.getRepository(Warehouse)),
      inventory(), stub({ existsForSlip: async () => false }), stub(), stub(), stub(), stub({ notifySlipProcessed: async () => {} }), ds,
    );
    await (svc as any).processInternal(randomUUID(), slip.id, 'approve', null);
    expect((await ds.getRepository(InventorySlip).findOneByOrFail({ id: slip.id })).status).toBe('APPROVED');
  });

  it('approving and receiving a stock transfer', async () => {
    const { from, to } = await stockSetup();
    const t = await ds.getRepository(InventoryTransfer).save({
      code: 'TR', fromWarehouseId: from.id, toWarehouseId: to.id, status: 'PENDING', createdByUserId: randomUUID(),
    } as never) as unknown as InventoryTransfer;
    await ds.getRepository(InventoryTransferItem).insert({ transferId: t.id, sku: 'S', quantity: 1 } as never);
    const svc = new InventoryTransferService(
      new InventoryTransferRepository(ds.getRepository(InventoryTransfer), ds.getRepository(InventoryTransferItem)),
      new WarehouseRepository(ds.getRepository(Warehouse)), inventory(), new VariantRepository(ds.getRepository(Variant)),
      stub(), ds, stub(), stub({ notifyTransferApproved: async () => {}, notifyTransferReceived: async () => {} }), stub(),
    );
    (svc as any).assertSyncPermission = () => {};
    (svc as any).assertTransferAccess = async () => {};
    await svc.approve(randomUUID(), [UserRole.SUPER_ADMIN], t.id);
    await svc.receive(randomUUID(), [UserRole.SUPER_ADMIN], t.id, { items: [{ sku: 'S', receivedQuantity: 1 }] } as never);
    expect((await ds.getRepository(InventoryTransfer).findOneByOrFail({ id: t.id })).status).toBe('RECEIVED');
  });

  /** RmaService with a notifier that reads the database, like the real one */
  function rmaService() {
    const notify = async () => {
      await ds.query('SELECT 1');
    };
    return new (RmaService as any)(
      ds, new RmaRepository(ds.getRepository(RmaRequest)), orderRepo(), stub(), stub(), stub(), stub(),
      stub({ dispatch: notify, toUser: notify }), stub(), stub(), stub(), stub({ emit: () => true }), stub(),
      stub({ syncRmaCompleted: async () => [] }),
    );
  }
  async function rma(o: Order, status: string): Promise<string> {
    const row = await ds.getRepository(RmaRequest).save({
      orderId: o.id, buyerId: o.buyerId, shopId: o.shopId, status, reason: 'x', bankInfo: {},
    } as never) as unknown as RmaRequest;
    return row.id;
  }

  it('closing a return after the goods went back', async () => {
    const o = await order('REFUND_APPROVED');
    const id = await rma(o, 'GOODS_RETURN_SHIPPED');
    await (rmaService() as any).closeWithGoodsReturned(randomUUID(), id, 'back');
    expect((await ds.getRepository(RmaRequest).findOneByOrFail({ id })).status).toBe('CLOSED');
  });

  it('completing a refund', async () => {
    const o = await order('REFUND_APPROVED');
    const id = await rma(o, 'REFUND_SENT');
    await (rmaService() as any).completeRefundPath(randomUUID(), [UserRole.SUPER_ADMIN], id, 'done');
    expect((await ds.getRepository(RmaRequest).findOneByOrFail({ id })).status).toBe('COMPLETED');
  });
});
