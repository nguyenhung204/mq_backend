import {
  canTransitionOrderStatus,
  OrderStatus,
} from '../../../common/constants/order-status';
import { UserRole } from '../../../common/constants/user-role';
import {
  ForbiddenActionException,
  OrderInvalidTransitionException,
  OrderNotFoundException,
} from '../../../common/errors/domain.exceptions';
import { RbacService } from '../../../common/rbac/rbac.service';
import { OrderAccessService } from '../shared/order-access.service';
import { OrderStatusService } from './order-status.service';

describe('OrderStatusService', () => {
  const dataSource = {
    transaction: jest.fn(async (fn: (m: unknown) => Promise<unknown>) => {
      const manager = {
        findOne: jest.fn(),
      };
      return fn(manager);
    }),
  };
  const orderRepo = {
    findById: jest.fn(),
    save: jest.fn(async (o: unknown) => o),
  };
  const itemRepo = {
    findByOrderId: jest.fn().mockResolvedValue([
      { variantId: 'v1', quantity: 2 },
    ]),
  };
  const historyRepo = {
    insert: jest.fn(),
    findByOrderId: jest.fn().mockResolvedValue([]),
  };
  const stock = { consumeReserved: jest.fn() };
  const ordersService = {
    toDetailView: jest.fn(async (o: { status: OrderStatus }) => o),
  };
  const access = {
    requirePermission: jest.fn(),
    hideFromStrangers: jest.fn(),
    assertResourceAccess: jest.fn().mockResolvedValue(undefined),
  };
  const orderNotify = {
    toUser: jest.fn(),
    toUsers: jest.fn(),
    toShopOwner: jest.fn(),
  };
  const audit = { info: jest.fn(), error: jest.fn() };
  const events = { emit: jest.fn() };

  const service = new OrderStatusService(
    dataSource as never,
    orderRepo as never,
    itemRepo as never,
    historyRepo as never,
    stock as never,
    ordersService as never,
    access as never,
    orderNotify as never,
    audit as never,
    events as never,
  );

  const baseOrder = {
    id: 'order-1',
    code: 'ORD-1',
    buyerId: 'buyer-1',
    shopId: 'shop-1',
    status: OrderStatus.PAID,
    subtotal: '29.99',
    shippingFee: '5.00',
    total: '34.99',
    currency: 'TWD',
    deliveredAt: null as Date | null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    access.assertResourceAccess.mockResolvedValue(undefined);
    itemRepo.findByOrderId.mockResolvedValue([
      { variantId: 'v1', quantity: 2 },
    ]);
    historyRepo.findByOrderId.mockResolvedValue([]);
    ordersService.toDetailView.mockImplementation(async (o) => o);
  });

  it('allows PAID → CONFIRMED', () => {
    expect(
      canTransitionOrderStatus(OrderStatus.PAID, OrderStatus.CONFIRMED),
    ).toBe(true);
  });

  it('rejects PENDING → CONFIRMED (must be PAID first for OFF_PLATFORM)', () => {
    expect(
      canTransitionOrderStatus(OrderStatus.PENDING, OrderStatus.CONFIRMED),
    ).toBe(false);
  });

  it('rejects skipping PACKED → DELIVERED', () => {
    expect(
      canTransitionOrderStatus(OrderStatus.PACKED, OrderStatus.DELIVERED),
    ).toBe(false);
  });

  it('rejects invalid transition', async () => {
    orderRepo.findById.mockResolvedValue({
      ...baseOrder,
      status: OrderStatus.PAID,
    });

    await expect(
      service.updateStatus(
        'seller-1',
        [UserRole.SELLER],
        'order-1',
        OrderStatus.SHIPPED,
      ),
    ).rejects.toBeInstanceOf(OrderInvalidTransitionException);
  });

  it('rejects missing order', async () => {
    orderRepo.findById.mockResolvedValue(null);

    await expect(
      service.updateStatus(
        'seller-1',
        [UserRole.SELLER],
        'missing',
        OrderStatus.CONFIRMED,
      ),
    ).rejects.toBeInstanceOf(OrderNotFoundException);
  });

  it('on DELIVERED consumes reserved and does not create settlement yet', async () => {
    const shipped = { ...baseOrder, status: OrderStatus.SHIPPED };
    orderRepo.findById.mockResolvedValue(shipped);

    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({ ...shipped }),
        };
        return fn(manager);
      },
    );

    const result = await service.updateStatus(
      'seller-1',
      [UserRole.SELLER],
      'order-1',
      OrderStatus.DELIVERED,
    );

    expect(stock.consumeReserved).toHaveBeenCalledWith(
      [{ variantId: 'v1', quantity: 2 }],
      expect.anything(),
    );
    expect(events.emit).toHaveBeenCalledWith(
      'order.delivered',
      expect.objectContaining({ orderId: 'order-1' }),
    );
    expect(events.emit).not.toHaveBeenCalledWith(
      'order.rank_qualify',
      expect.anything(),
    );
    expect(events.emit).not.toHaveBeenCalledWith(
      'order.sales_eligible',
      expect.anything(),
    );
    // Revenue / đối soát only after sales-eligible cron — not on DELIVERED.
    expect(events.emit).toHaveBeenCalledTimes(1);
    expect(orderNotify.toUser).toHaveBeenCalledWith(
      expect.any(String),
      'Order status updated',
      expect.stringContaining('DELIVERED'),
      'ORDER_STATUS_UPDATED',
      expect.objectContaining({
        orderId: 'order-1',
        shopId: 'shop-1',
        status: 'DELIVERED',
      }),
    );
    expect(result.data.status).toBe(OrderStatus.DELIVERED);
  });

  it('MQ-01: a manual order takes the typed completion date as its delivery date, a normal one the current time', async () => {
    const run = async (extra: Record<string, unknown>) => {
      const shipped = { ...baseOrder, status: OrderStatus.SHIPPED, ...extra };
      orderRepo.findById.mockResolvedValue(shipped);
      dataSource.transaction.mockImplementation(async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) =>
        fn({ findOne: jest.fn().mockResolvedValue({ ...shipped }) }),
      );
      orderRepo.save.mockClear();
      await service.updateStatus('seller-1', [UserRole.SELLER], 'order-1', OrderStatus.DELIVERED);
      return orderRepo.save.mock.calls[0][0] as { deliveredAt: Date; manualRecordedAt?: Date };
    };
    const typed = new Date('2027-01-05T16:00:00.000Z'); // a future date is kept as typed
    const manual = await run({ manualCompletedAt: typed });
    expect(manual.deliveredAt).toEqual(typed);
    expect(Date.now() - manual.manualRecordedAt!.getTime()).toBeLessThan(5000);
    const normal = await run({ manualCompletedAt: null });
    expect(Date.now() - normal.deliveredAt.getTime()).toBeLessThan(5000);
    expect(normal.manualRecordedAt).toBeUndefined();
  });

  // A5: WAREHOUSE/CS (UPDATE_ORDER=ALL) must not confirm/deliver orders because
  // DELIVERED starts the commission-eligibility clock. Real RBAC matrix here.
  describe('role gate on commission-relevant transitions (A5)', () => {
    const real = new OrderStatusService(
      dataSource as never,
      orderRepo as never,
      itemRepo as never,
      historyRepo as never,
      stock as never,
      ordersService as never,
      new OrderAccessService(new RbacService(), {} as never),
      orderNotify as never,
      audit as never,
      events as never,
    );

    it.each([UserRole.WAREHOUSE, UserRole.CS])(
      '%s cannot move an order to CONFIRMED or DELIVERED',
      async (role) => {
        for (const next of [OrderStatus.CONFIRMED, OrderStatus.DELIVERED]) {
          await expect(
            real.updateStatus('u1', [role], 'order-1', next),
          ).rejects.toBeInstanceOf(ForbiddenActionException);
        }
        expect(orderRepo.findById).not.toHaveBeenCalled();
      },
    );

    it.each([UserRole.WAREHOUSE, UserRole.CS])(
      '%s still passes the gate for PACKED and SHIPPED',
      async (role) => {
        orderRepo.findById.mockResolvedValue(null);
        for (const next of [OrderStatus.PACKED, OrderStatus.SHIPPED]) {
          await expect(
            real.updateStatus('u1', [role], 'order-1', next),
          ).rejects.toBeInstanceOf(OrderNotFoundException);
        }
      },
    );

    it.each([UserRole.SELLER, UserRole.ADMIN, UserRole.SUPER_ADMIN])(
      '%s passes the gate for CONFIRMED and DELIVERED',
      async (role) => {
        orderRepo.findById.mockResolvedValue(null);
        for (const next of [OrderStatus.CONFIRMED, OrderStatus.DELIVERED]) {
          await expect(
            real.updateStatus('u1', [role], 'order-1', next),
          ).rejects.toBeInstanceOf(OrderNotFoundException);
        }
      },
    );

    it('M-2: SELLER+WAREHOUSE cannot confirm/deliver another shop order; own shop still works', async () => {
      const shopsService = {
        resolveShopForInventoryActor: jest.fn().mockResolvedValue({ id: 'shop-own' }),
        resolveStaffBoundShopId: jest.fn().mockResolvedValue(null),
        isShopOwner: jest.fn().mockResolvedValue(false),
      };
      const multi = new OrderStatusService(
        dataSource as never,
        orderRepo as never,
        itemRepo as never,
        historyRepo as never,
        stock as never,
        ordersService as never,
        new OrderAccessService(new RbacService(), shopsService as never),
        orderNotify as never,
        audit as never,
        events as never,
      );
      const roles = [UserRole.SELLER, UserRole.WAREHOUSE];
      orderRepo.findById.mockResolvedValue({
        ...baseOrder,
        shopId: 'shop-other',
        status: OrderStatus.PACKED,
      });
      await expect(
        multi.updateStatus('u1', roles, 'order-1', OrderStatus.DELIVERED),
      ).rejects.toBeInstanceOf(ForbiddenActionException);
      expect(dataSource.transaction).not.toHaveBeenCalled();

      // PACKED/SHIPPED keep warehouse's platform-wide scope.
      orderRepo.findById.mockResolvedValue({
        ...baseOrder,
        shopId: 'shop-other',
        status: OrderStatus.CONFIRMED,
      });
      await expect(
        multi.updateStatus('u1', roles, 'order-1', OrderStatus.PACKED),
      ).rejects.not.toBeInstanceOf(ForbiddenActionException);
    });

    // S12/S13/S14/S19: table over the REAL OrderAccessService + matrix.
    describe('real-access role x step x shop table', () => {
      const shopsService = {
        resolveShopForInventoryActor: jest.fn().mockResolvedValue({ id: 'shop-own' }),
        resolveStaffBoundShopId: jest.fn().mockResolvedValue(null),
        isShopOwner: jest.fn().mockResolvedValue(false),
      };
      const real2 = new OrderStatusService(
        dataSource as never,
        orderRepo as never,
        itemRepo as never,
        historyRepo as never,
        stock as never,
        ordersService as never,
        new OrderAccessService(new RbacService(), shopsService as never),
        orderNotify as never,
        audit as never,
        events as never,
      );
      const FROM: Record<string, OrderStatus> = {
        [OrderStatus.CONFIRMED]: OrderStatus.PAID,
        [OrderStatus.PACKED]: OrderStatus.CONFIRMED,
        [OrderStatus.SHIPPED]: OrderStatus.PACKED,
        [OrderStatus.DELIVERED]: OrderStatus.SHIPPED,
      };
      const R = UserRole;
      const OWN = 'shop-own';
      const OTHER = 'shop-other';
      const A = true;
      const D = false;
      // [label, roles, shop, CONFIRMED, PACKED, SHIPPED, DELIVERED]
      const TABLE: Array<[string, UserRole[], string, boolean, boolean, boolean, boolean]> = [
        ['SELLER own shop', [R.SELLER], OWN, A, A, A, A],
        ['SELLER other shop', [R.SELLER], OTHER, D, D, D, D],
        ['SELLER+WAREHOUSE other shop', [R.SELLER, R.WAREHOUSE], OTHER, D, A, A, D],
        ['SELLER+CS other shop', [R.SELLER, R.CS], OTHER, D, A, A, D],
        ['SELLER+WAREHOUSE own shop', [R.SELLER, R.WAREHOUSE], OWN, A, A, A, A],
        ['WAREHOUSE alone', [R.WAREHOUSE], OTHER, D, A, A, D],
        ['CS alone', [R.CS], OTHER, D, A, A, D],
        ['ADMIN any shop', [R.ADMIN], OTHER, A, A, A, A],
        ['SUPER_ADMIN any shop', [R.SUPER_ADMIN], OTHER, A, A, A, A],
      ];

      it.each(TABLE)('%s', async (_l, roles, shop, c, p, sh, d) => {
        const expected: Array<[OrderStatus, boolean]> = [
          [OrderStatus.CONFIRMED, c],
          [OrderStatus.PACKED, p],
          [OrderStatus.SHIPPED, sh],
          [OrderStatus.DELIVERED, d],
        ];
        for (const [next, ok] of expected) {
          jest.clearAllMocks();
          orderRepo.findById.mockResolvedValue({
            ...baseOrder,
            shopId: shop,
            status: FROM[next],
          });
          const err = await real2
            .updateStatus('u1', roles, 'order-1', next)
            .then(() => null, (e: unknown) => e);
          const reachedTx = dataSource.transaction.mock.calls.length > 0;
          // a plain seller of another shop is told the order does not exist
          const refused = err instanceof ForbiddenActionException || err instanceof OrderNotFoundException;
          expect({ next, refused, reachedTx }).toEqual({
            next,
            refused: !ok,
            reachedTx: ok,
          });
        }
      });
    });

    it('BUYER has no UPDATE_ORDER at all', async () => {
      await expect(
        real.updateStatus('u1', [UserRole.BUYER], 'order-1', OrderStatus.PACKED),
      ).rejects.toBeInstanceOf(ForbiddenActionException);
    });
  });
});
