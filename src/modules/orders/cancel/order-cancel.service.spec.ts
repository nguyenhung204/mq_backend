import { OrderStatus } from '../../../common/constants/order-status';
import { refundCaseRecorderStub } from '../../../common/testing/refund-case-recorder.stub';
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
    hideFromStrangers: jest.fn(),
    assertResourceAccess: jest.fn(),
    assertStaffShopConfinement: jest.fn().mockResolvedValue(undefined),
    resolveStaffListShopId: jest.fn().mockResolvedValue(null),
    hasReviewScope: jest.fn().mockReturnValue(false),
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
    dispatch: jest.fn(),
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
    refundCaseRecorderStub() as never,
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
    currency: 'TWD',
    cancelReason: null as string | null,
  };

  const pendingOrder = { ...paidOrder, status: OrderStatus.PENDING };

  beforeEach(() => {
    jest.clearAllMocks();
    access.hasReviewScope.mockReturnValue(false);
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
          findOne: jest.fn(async () => ({ ...(await orderRepo.findById()) })),
          insert: jest.fn(),
        };
        return fn(manager);
      },
    );
  });

  it('buyer self-cancel notifies seller in-app only', async () => {
    orderRepo.findById.mockResolvedValue({ ...pendingOrder });

    await service.cancelAsActor(
      'buyer-1',
      [UserRole.BUYER],
      'order-1',
      'Changed mind',
    );

    expect(stock.release).toHaveBeenCalled();
    expect(orderNotify.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'ORDER_CANCELLED',
        context: expect.objectContaining({
          skipUserId: 'buyer-1',
          buyerId: 'buyer-1',
        }),
      }),
    );
    expect(mailService.send).not.toHaveBeenCalled();
  });

  it('seller cancel notifies buyer in-app and email, not self', async () => {
    orderRepo.findById.mockResolvedValue({ ...pendingOrder });

    await service.cancelAsActor(
      'seller-1',
      [UserRole.SELLER],
      'order-1',
      'Out of stock',
    );

    expect(orderNotify.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'ORDER_CANCELLED',
        context: expect.objectContaining({
          skipUserId: 'seller-1',
          buyerId: 'buyer-1',
        }),
      }),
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
    expect(orderNotify.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'ORDER_CANCELLED',
        context: expect.objectContaining({
          skipUserId: 'admin-1',
          buyerId: 'buyer-1',
        }),
      }),
    );
    expect(mailService.send).toHaveBeenCalled();
    expect(stock.release).toHaveBeenCalled();
  });

  it('N1: the admin path asks the staff shop confinement before it cancels, and stops when it refuses', async () => {
    orderRepo.findById.mockResolvedValue({ ...paidOrder });
    access.assertStaffShopConfinement.mockRejectedValueOnce(new ForbiddenActionException());

    await expect(
      service.cancelAsAdmin('cs-1', [UserRole.CS], 'order-1', 'Admin cancel'),
    ).rejects.toBeInstanceOf(ForbiddenActionException);

    expect(access.assertStaffShopConfinement).toHaveBeenCalledWith('cs-1', [UserRole.CS], paidOrder.shopId);
    expect(stock.release).not.toHaveBeenCalled();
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
    expect(orderNotify.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'ORDER_CANCELLED',
        context: expect.objectContaining({ buyerId: 'buyer-1' }),
      }),
    );
  });

  it('R4: the refund text names the amount the buyer paid in the display currency, not the TWD total', async () => {
    orderRepo.findById.mockResolvedValue({
      ...paidOrder,
      total: '2005.00',
      displayCurrency: 'VND',
      displayTotal: '1632090.45',
      fxRate: '814.09',
    });

    await service.cancelAsAdmin('admin-1', [UserRole.ADMIN], 'order-1', 'Admin cancel');

    const body = (orderNotify.dispatch.mock.calls[0][0] as { context: { body: string } }).context.body;
    expect(body).toContain('refund of 1632090 VND');
    expect(body).not.toContain('2005');
    const mail = mailService.send.mock.calls[0][0] as { variables: { message: string } };
    expect(mail.variables.message).toContain('1632090 VND');
  });
});
