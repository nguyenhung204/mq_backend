import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { OrderStatus } from '../../../common/constants/order-status';
import { PaymentMethod } from '../../../common/constants/payment-method';
import { PermissionScope } from '../../../common/constants/permissions';
import { ProductStatus } from '../../../common/constants/product-status';
import { UserRole } from '../../../common/constants/user-role';
import { ErrorCode } from '../../../common/errors/error-codes';
import {
  dropScratchDb,
  openScratchDb,
} from '../../../common/testing/scratch-db';
import { CountryRegions1724810000000 } from '../../../database/migrations/1724810000000-CountryRegions';
import { QuarterlyRankSnapshot } from '../../commission/entities/quarterly-rank-snapshot.entity';
import { Region } from '../../regions/entities/region.entity';
import { RegionsService } from '../../regions/regions.service';
import { User } from '../../users/entities/user.entity';
import { UsersRepository } from '../../users/users.repository';
import { UsersService } from '../../users/users.service';
import { Order } from '../entities/order.entity';
import { OrderRepository } from '../shared/order.repository';
import { CheckoutService } from './checkout.service';

/**
 * C3a INV-G2 / G8 on real Postgres: the real CheckoutService, OrderRepository, UsersService and RegionsService write
 * real rows (stock, items, notifications, fx and shipping are stubs). The row is what is asserted.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('checkout stamps the order region (C3a, real DB)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  let svc: CheckoutService;
  let usersService: UsersService;
  const stock = { reserve: jest.fn() };
  const address = { fullName: 'B', phone: '1', line1: 'a', city: 'c' };
  const variant = { id: randomUUID(), shopId: randomUUID(), productId: randomUUID(), sku: 'S1', sellingPrice: '10.00' };

  const mkUser = async (region?: string) => {
    const id = randomUUID();
    await ds.query(
      `INSERT INTO users (id, email, password_hash, roles${region ? ', region_code' : ''}) VALUES ($1, $2, 'x', 'BUYER'${region ? ', $3' : ''})`,
      [id, `u${id.slice(0, 8)}@example.com`, ...(region ? [region] : [])],
    );
    return id;
  };
  const place = (buyer: string, regionCode?: string) =>
    svc.checkout(buyer, [UserRole.BUYER], {
      items: [{ variantId: variant.id, quantity: 1 }],
      shippingAddress: address,
      paymentMethod: PaymentMethod.MOCK,
      ...(regionCode === undefined ? {} : { regionCode }),
    });
  const regionOfOrder = async (id: string) =>
    (await ds.query('SELECT region_code FROM orders WHERE id = $1', [id]))[0].region_code as string;
  const orderCount = async () => (await ds.query('SELECT count(*)::int AS n FROM orders'))[0].n as number;

  beforeAll(async () => {
    ds = await openScratchDb('t_checkout_region', {
      entities: [User, Order, QuarterlyRankSnapshot, Region],
      synchronize: true,
    });
    const qr = ds.createQueryRunner();
    await new CountryRegions1724810000000().up(qr);
    await qr.release();
    usersService = new UsersService(new UsersRepository(ds.getRepository(User)));
    const orderRepo = new OrderRepository(ds.getRepository(Order));
    const shopOwner = randomUUID();
    svc = new CheckoutService(
      ds,
      orderRepo,
      { insertMany: jest.fn(), findByOrderId: jest.fn(async () => []) } as never,
      { insert: jest.fn() } as never,
      { findByIds: jest.fn(async () => [variant]) } as never,
      { findByWarehouseAndVariant: jest.fn(async () => ({ availableStock: 100 })) } as never,
      { findAllByShop: jest.fn(async () => [{ id: 'wh-1' }]) } as never,
      { findById: jest.fn(async () => ({ id: variant.productId, title: 'P', status: ProductStatus.ACTIVE, images: [] })) } as never,
      { findById: jest.fn(async () => ({ id: variant.shopId, ownerId: shopOwner, status: 'APPROVED', isSuspended: false })) } as never,
      usersService,
      { quote: jest.fn(async () => ({ fee: '5.00' })) } as never,
      { resolveInitialStatus: () => ({ status: OrderStatus.PAID, paidAt: new Date() }) } as never,
      stock as never,
      { toUser: jest.fn(), toUsers: jest.fn(), toShopOwner: jest.fn() } as never,
      { send: jest.fn() } as never,
      { can: () => true, getScope: () => PermissionScope.ALL } as never,
      { info: jest.fn(), error: jest.fn() } as never,
      {
        resolveSnapshot: async () => ({ displayCurrency: 'TWD', fxRate: '1', fxAsOf: new Date(), displayTotal: '15.00' }),
      } as never,
      new RegionsService(ds.getRepository(Region)),
    );
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_checkout_region');
  });
  beforeEach(() => jest.clearAllMocks());

  it('a non-TW buyer who sends no region: the order row carries the BUYER region (a missing/ignored region cannot hide behind a TW default)', async () => {
    const buyer = await mkUser('VN');
    const r = await place(buyer);
    expect(r.data.regionCode).toBe('VN');
    expect(await regionOfOrder(r.data.id)).toBe('VN');
  });

  it('the request region wins over the buyer region and is stored upper case', async () => {
    const buyer = await mkUser('VN');
    const r = await place(buyer, 'sg');
    expect(await regionOfOrder(r.data.id)).toBe('SG');
  });

  it('admin on behalf: the buyer region is used, an explicit region wins', async () => {
    const buyer = await mkUser('MY');
    const a = await svc.checkoutAsAdmin('admin-1', [UserRole.ADMIN], buyer, {
      items: [{ variantId: variant.id, quantity: 1 }],
      shippingAddress: address,
      paymentMethod: PaymentMethod.MOCK,
    });
    expect(await regionOfOrder(a.data.id)).toBe('MY');
    const b = await svc.checkoutAsAdmin('admin-1', [UserRole.ADMIN], buyer, {
      items: [{ variantId: variant.id, quantity: 1 }],
      shippingAddress: address,
      paymentMethod: PaymentMethod.MOCK,
      regionCode: 'TW',
    });
    expect(await regionOfOrder(b.data.id)).toBe('TW');
  });

  it('INV-G10: the buyer changes region later: every earlier order keeps its own region, the next one uses the new one', async () => {
    const buyer = await mkUser('TW');
    const first = await place(buyer);
    await usersService.changeRegion(buyer, 'VN');
    const second = await place(buyer);
    await usersService.changeRegion(buyer, 'SG');
    expect(await regionOfOrder(first.data.id)).toBe('TW');
    expect(await regionOfOrder(second.data.id)).toBe('VN');
  });

  it('an unknown region is refused (400 REGION_INVALID) and no order row, no stock reservation exists', async () => {
    const buyer = await mkUser('TW');
    const before = await orderCount();
    for (const bad of ['US', 'us', '', 'XX']) {
      await expect(place(buyer, bad)).rejects.toMatchObject({ code: ErrorCode.REGION_INVALID });
    }
    expect(await orderCount()).toBe(before);
    expect(stock.reserve).not.toHaveBeenCalled();
  });

  it('a switched-off region is refused for new orders; the orders already placed there stay', async () => {
    const buyer = await mkUser('TW');
    const early = await place(buyer, 'MY');
    await ds.query(`UPDATE regions SET enabled = false WHERE code = 'MY'`);
    try {
      await expect(place(buyer, 'MY')).rejects.toMatchObject({ code: ErrorCode.REGION_INVALID });
      await usersService.changeRegion(buyer, 'MY'); // the user still points at it (a stale choice)
      await expect(place(buyer)).rejects.toMatchObject({ code: ErrorCode.REGION_INVALID });
    } finally {
      await ds.query(`UPDATE regions SET enabled = true WHERE code = 'MY'`);
    }
    expect(await regionOfOrder(early.data.id)).toBe('MY');
  });

  it('F5: a region switched off AFTER the early check but before the insert is refused inside the transaction: no order, no stock reserved for it', async () => {
    const buyer = await mkUser('TW');
    const regions = new RegionsService(ds.getRepository(Region));
    const real = regions.assertEnabled.bind(regions);
    const spy = jest.spyOn(regions, 'assertEnabled').mockImplementation(async (...a: Parameters<RegionsService['assertEnabled']>) => {
      const r = await real(...a);
      await ds.query(`UPDATE regions SET enabled = false WHERE code = 'MY'`); // the admin acts in the window
      return r;
    });
    (svc as unknown as { regions: RegionsService }).regions = regions;
    const before = await orderCount();
    try {
      await expect(place(buyer, 'MY')).rejects.toMatchObject({ code: ErrorCode.REGION_INVALID });
      expect(await orderCount()).toBe(before);
      expect(stock.reserve).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      await ds.query(`UPDATE regions SET enabled = true WHERE code = 'MY'`);
    }
  });

  it('F5: the in-transaction check holds the region row (FOR SHARE): a concurrent switch-off waits for the order to commit', async () => {
    const regions = new RegionsService(ds.getRepository(Region));
    const qr = ds.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    try {
      await regions.assertEnabledLocked('SG', qr.manager);
      const other = ds.createQueryRunner();
      await other.connect();
      await other.query(`SET lock_timeout = '300ms'`);
      await expect(other.query(`UPDATE regions SET enabled = false WHERE code = 'SG'`)).rejects.toThrow(/lock timeout|lock_timeout|canceling statement/i);
      await other.release();
    } finally {
      await qr.rollbackTransaction();
      await qr.release();
    }
    expect((await ds.query(`SELECT enabled FROM regions WHERE code = 'SG'`))[0].enabled).toBe(true);
  });

  it('INV-G8: no order row can exist without a valid region, whatever path wrote it', async () => {
    expect(
      (await ds.query(`SELECT count(*)::int AS n FROM orders o LEFT JOIN regions r ON r.code = o.region_code WHERE r.code IS NULL`))[0].n,
    ).toBe(0);
  });
});
