import { OrderStatus } from '../../common/constants/order-status';
import { UserRole } from '../../common/constants/user-role';
import {
  ForbiddenActionException,
  OrderNotCancellableException,
  OrderNotFoundException,
} from '../../common/errors/domain.exceptions';
import { OrderCancelService } from './order-cancel.service';

describe('OrderCancelService', () => {
  const dataSource = {
    transaction: jest.fn(),
  };
  const orderRepo = {
    findById: jest.fn(),
    save: jest.fn(async (o: unknown) => o),
  };
  const itemRepo = {
    findByOrderId: jest.fn().mockResolvedValue([{ variantId: 'v1', quantity: 1 }]),
  };
  const historyRepo = {
    insert: jest.fn(),
    findByOrderId: jest.fn().mockResolvedValue([]),
  };
  const stock = { release: jest.fn() };
  const ordersService = {
    toDetailView: jest.fn(async (o: unknown) => o),
  };
  const access = {
    requirePermission: jest.fn(),
    requireReviewScope: jest.fn(),
    assertResourceAccess: jest.fn(),
  };
  const shopsRepo = {
    findById: jest.fn().mockResolvedValue({ id: 'shop-1', ownerId: 'owner-1' }),
  };
  const usersService = {
    findById: jest.fn().mockResolvedValue({
      id: 'buyer-1',
      email: 'buyer@example.com',
    }),
  };
  const notifications = { create: jest.fn() };
  const mailService = { send: jest.fn() };
  const audit = { info: jest.fn(), error: jest.fn() };

  const service = new OrderCancelService(
    dataSource as never,
    orderRepo as never,
    itemRepo as never,
    historyRepo as never,
    stock as never,
    ordersService as never,
    access as never,
    shopsRepo as never,
    usersService as never,
    notifications as never,
    mailService as never,
    audit as never,
  );

  const paidOrder = {
    id: 'order-1',
    code: 'ORD-1',
    buyerId: 'buyer-1',
    shopId: 'shop-1',
    status: OrderStatus.PAID,
    subtotal: '10.00',
    shippingFee: '5.00',
    total: '15.00',
    currency: 'USD',
    cancelReason: null as string | null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    access.assertResourceAccess.mockResolvedValue(undefined);
    shopsRepo.findById.mockResolvedValue({ id: 'shop-1', ownerId: 'owner-1' });
    itemRepo.findByOrderId.mockResolvedValue([
      { variantId: 'v1', quantity: 1 },
    ]);
    historyRepo.findByOrderId.mockResolvedValue([]);
    usersService.findById.mockResolvedValue({
      id: 'buyer-1',
      email: 'buyer@example.com',
    });
    ordersService.toDetailView.mockImplementation(async (o: unknown) => o);
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({ ...paidOrder }),
        };
        return fn(manager);
      },
    );
  });

  it('buyer self-cancel notifies seller in-app only', async () => {
    orderRepo.findById.mockResolvedValue({ ...paidOrder });

    await service.cancelAsActor(
      'buyer-1',
      [UserRole.BUYER],
      'order-1',
      'Changed mind',
    );

    expect(stock.release).toHaveBeenCalled();
    expect(notifications.create).toHaveBeenCalledWith({
      userId: 'owner-1',
      title: 'Order cancelled',
      body: expect.stringContaining('ORD-1'),
    });
    expect(notifications.create).toHaveBeenCalledTimes(1);
    expect(mailService.send).not.toHaveBeenCalled();
  });

  it('seller cancel notifies buyer in-app and email, not self', async () => {
    orderRepo.findById.mockResolvedValue({ ...paidOrder });
    shopsRepo.findById.mockResolvedValue({ id: 'shop-1', ownerId: 'seller-1' });

    await service.cancelAsActor(
      'seller-1',
      [UserRole.SELLER],
      'order-1',
      'Out of stock',
    );

    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'buyer-1' }),
    );
    expect(notifications.create).not.toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'seller-1' }),
    );
    expect(mailService.send).toHaveBeenCalledWith(
      expect.objectContaining({
        template: 'ORDER_CANCELLED',
        to: 'buyer@example.com',
      }),
    );
  });

  it('rejects SHIPPED order', async () => {
    orderRepo.findById.mockResolvedValue({
      ...paidOrder,
      status: OrderStatus.SHIPPED,
    });

    await expect(
      service.cancelAsActor('buyer-1', [UserRole.BUYER], 'order-1', 'Too late'),
    ).rejects.toBeInstanceOf(OrderNotCancellableException);
  });

  it('rejects other buyer cancelling', async () => {
    orderRepo.findById.mockResolvedValue({ ...paidOrder });
    access.assertResourceAccess.mockRejectedValue(
      new ForbiddenActionException(),
    );

    await expect(
      service.cancelAsActor('buyer-2', [UserRole.BUYER], 'order-1', 'Nope'),
    ).rejects.toBeInstanceOf(ForbiddenActionException);
  });

  it('admin cancel notifies buyer and seller', async () => {
    orderRepo.findById.mockResolvedValue({ ...paidOrder });

    await service.cancelAsAdmin(
      'admin-1',
      [UserRole.ADMIN],
      'order-1',
      'Admin cancel',
    );

    expect(access.requireReviewScope).toHaveBeenCalled();
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'buyer-1' }),
    );
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'owner-1' }),
    );
    expect(mailService.send).toHaveBeenCalled();
    expect(stock.release).toHaveBeenCalled();
  });

  it('rejects missing order', async () => {
    orderRepo.findById.mockResolvedValue(null);

    await expect(
      service.cancelAsActor('buyer-1', [UserRole.BUYER], 'x', 'Gone'),
    ).rejects.toBeInstanceOf(OrderNotFoundException);
  });

  it('cancelExpiredPending releases stock for PENDING', async () => {
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...paidOrder,
            status: OrderStatus.PENDING,
          }),
        };
        return fn(manager);
      },
    );

    const ok = await service.cancelExpiredPending(
      'order-1',
      'Auto-cancelled: unpaid PENDING over 30 days',
    );

    expect(ok).toBe(true);
    expect(stock.release).toHaveBeenCalled();
    expect(historyRepo.insert).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: null }),
      expect.anything(),
    );
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'owner-1' }),
    );
  });
});
