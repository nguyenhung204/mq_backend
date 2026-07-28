import { OrderStatus } from '../../../common/constants/order-status';
import { UserRole } from '../../../common/constants/user-role';
import {
  ForbiddenActionException,
  OrderNotCancellableException,
  OrderNotFoundException,
} from '../../../common/errors/domain.exceptions';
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
  const usersService = {
    findById: jest.fn().mockResolvedValue({
      id: 'buyer-1',
      email: 'buyer@example.com',
    }),
  };
  const orderNotify = {
    toUser: jest.fn(),
    toUsers: jest.fn(),
    toShopOwner: jest.fn(),
  };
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
    usersService as never,
    orderNotify as never,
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
    expect(orderNotify.toShopOwner).toHaveBeenCalledWith(
      'shop-1',
      'Order cancelled',
      expect.stringContaining('ORD-1'),
      'ORDER_CANCELLED',
      expect.objectContaining({ orderId: 'order-1', shopId: 'shop-1' }),
      { skipUserId: 'buyer-1' },
    );
    expect(orderNotify.toUser).not.toHaveBeenCalled();
    expect(mailService.send).not.toHaveBeenCalled();
  });

  it('seller cancel notifies buyer in-app and email, not self', async () => {
    orderRepo.findById.mockResolvedValue({ ...paidOrder });

    await service.cancelAsActor(
      'seller-1',
      [UserRole.SELLER],
      'order-1',
      'Out of stock',
    );

    expect(orderNotify.toUser).toHaveBeenCalledWith(
      'buyer-1',
      'Order cancelled',
      expect.stringContaining('ORD-1'),
      'ORDER_CANCELLED',
      expect.objectContaining({ orderId: 'order-1', shopId: 'shop-1' }),
    );
    expect(orderNotify.toShopOwner).toHaveBeenCalledWith(
      'shop-1',
      'Order cancelled',
      expect.stringContaining('ORD-1'),
      'ORDER_CANCELLED',
      expect.objectContaining({ orderId: 'order-1', shopId: 'shop-1' }),
      { skipUserId: 'seller-1' },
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
    expect(orderNotify.toUser).toHaveBeenCalledWith(
      'buyer-1',
      'Order cancelled',
      expect.stringContaining('ORD-1'),
      'ORDER_CANCELLED',
      expect.objectContaining({ orderId: 'order-1', shopId: 'shop-1' }),
    );
    expect(orderNotify.toShopOwner).toHaveBeenCalledWith(
      'shop-1',
      'Order cancelled',
      expect.stringContaining('ORD-1'),
      'ORDER_CANCELLED',
      expect.objectContaining({ orderId: 'order-1', shopId: 'shop-1' }),
      { skipUserId: 'admin-1' },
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
    expect(orderNotify.toShopOwner).toHaveBeenCalledWith(
      'shop-1',
      'Order cancelled',
      expect.stringContaining('ORD-1'),
      'ORDER_CANCELLED',
      expect.objectContaining({ orderId: 'order-1', shopId: 'shop-1' }),
      { skipUserId: undefined },
    );
  });
});
