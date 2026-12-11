import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { UserRole } from '../../../common/constants/user-role';
import { RbacService } from '../../../common/rbac/rbac.service';
import { dropScratchDb, openScratchDb, scratchSchemaOf } from '../../../common/testing/scratch-db';
import { User } from '../../users/entities/user.entity';
import { Order } from '../entities/order.entity';
import { OrderStatusHistory } from '../entities/order-status-history.entity';
import { RmaRequest } from '../entities/rma-request.entity';
import { OrderAccessService } from '../shared/order-access.service';
import { OrderRepository } from '../shared/order.repository';
import { RmaService } from './rma.service';

/** Opening a return must not take a second DB connection while it holds the order row lock. */
(process.env.TEST_DB_URL ? describe : describe.skip)('RMA create: parallel strangers cannot exhaust the DB pool (real DB)', () => {
  jest.setTimeout(60000);
  it('6 strangers on one order with a pool of 3 are all answered', async () => {
    const entities = [User, Order, OrderStatusHistory, RmaRequest];
    const base = await openScratchDb('t_rma_pool', { entities, synchronize: true });
    const schema = scratchSchemaOf(base) as string;
    const ds = new DataSource({
      type: 'postgres', url: process.env.TEST_DB_URL, schema, entities,
      extra: { max: 3, connectionTimeoutMillis: 4000, options: `-c search_path=${schema},public` },
    });
    await ds.initialize();
    const orderId = randomUUID();
    await ds.getRepository(Order).insert({
      id: orderId, code: 'P', regionCode: 'TW', buyerId: randomUUID(), shopId: randomUUID(), status: 'DELIVERED',
      paymentMethod: 'BANK_TRANSFER', subtotal: '1.00', shippingFee: '0.00', total: '1.00', currency: 'TWD', shippingAddress: { fullName: 'x' },
    } as never);
    const shops = {
      resolveStaffBoundShopId: async () => null,
      resolveShopForInventoryActor: async () => {
        await ds.query('SELECT 1'); // the real one reads users + shops
        return { id: 'other' };
      },
      isShopOwner: async () => {
        await ds.query('SELECT 1');
        return false;
      },
    };
    const args = new Array(20).fill({});
    args[0] = ds;
    args[2] = new OrderRepository(ds.getRepository(Order));
    args[8] = new OrderAccessService(new RbacService(), shops as never);
    const svc = new (RmaService as any)(...args) as RmaService;
    const out = await Promise.all(
      Array.from({ length: 6 }, () =>
        svc.create(randomUUID(), [UserRole.BUYER], orderId, { reason: 'x', bankInfo: {} as never }).then(
          () => 'created',
          (e: Error) => e.constructor.name + (e.message.includes('timeout') ? ' (' + e.message + ')' : ''),
        ),
      ),
    );
    await ds.destroy();
    await dropScratchDb(base, 't_rma_pool');
    expect(out).toEqual(Array(6).fill('OrderNotFoundException'));
  });
});
