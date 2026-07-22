import { OrderStatus } from '../../common/constants/order-status';
import { PermissionScope } from '../../common/constants/permissions';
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
    findByOrderId: jest.fn().mockResolvedValue([
      { variantId: 'v1', quantity: 1 },
    ]),
  };
  const historyRepo = {
    insert: jest.fn(),
    findByOrderId: jest.fn().mockResolvedValue([]),
  };
  const stock = { release: jest.fn() };
  const shopsService = {
    resolveShopForInventoryActor: jest.fn().mockResolvedValue({ id: 'shop-1' }),
  };
  const usersService = {
    findById: jest.fn().mockResolvedValue({
      id: 'buyer-1',
      email: 'buyer@example.com',
    }),
  };
  const notifications = { create: jest.fn() };
  const mailService = { send: jest.fn() };
  const rbac = {
    can: jest.fn().mockReturnValue(true),
    getScope: jest.fn().mockReturnValue(PermissionScope.SELF),
  };
  const audit = { info: jest.fn(), error: jest.fn() };

  const service = new OrderCancelService(
    dataSource as never,
    orderRepo as never,
    itemRepo as never,
    historyRepo as never,
    stock as never,
    shopsService as never,
    usersService as never,
    notifications as never,
    mailService as never,
    rbac as never,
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
    rbac.can.mockReturnValue(true);
    rbac.getScope.mockReturnValue(PermissionScope.SELF);
    itemRepo.findByOrderId.mockResolvedValue([
      { variantId: 'v1', quantity: 1 },
    ]);
    historyRepo.findByOrderId.mockResolvedValue([]);
    usersService.findById.mockResolvedValue({
      id: 'buyer-1',
      email: 'buyer@example.com',
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({ ...paidOrder }),
        };
        return fn(manager);
      },
    );
  });

  it('buyer self-cancel does not notify', async () => {
    orderRepo.findById.mockResolvedValue({ ...paidOrder });

    await service.cancelAsActor(
      'buyer-1',
      [UserRole.BUYER],
      'order-1',
      'Changed mind',
    );

    expect(stock.release).toHaveBeenCalled();
    expect(notifications.create).not.toHaveBeenCalled();
    expect(mailService.send).not.toHaveBeenCalled();
  });

  it('seller cancel notifies buyer in-app and email', async () => {
    orderRepo.findById.mockResolvedValue({ ...paidOrder });
    rbac.getScope.mockReturnValue(PermissionScope.SHOP);

    await service.cancelAsActor(
      'seller-1',
      [UserRole.SELLER],
      'order-1',
      'Out of stock',
    );

    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'buyer-1' }),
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
    rbac.getScope.mockReturnValue(PermissionScope.SELF);

    await expect(
      service.cancelAsActor('buyer-2', [UserRole.BUYER], 'order-1', 'Nope'),
    ).rejects.toBeInstanceOf(ForbiddenActionException);
  });

  it('admin cancel notifies buyer', async () => {
    orderRepo.findById.mockResolvedValue({ ...paidOrder });
    rbac.getScope.mockReturnValue(PermissionScope.ALL);

    await service.cancelAsAdmin(
      'admin-1',
      [UserRole.ADMIN],
      'order-1',
      'Admin cancel',
    );

    expect(notifications.create).toHaveBeenCalled();
    expect(mailService.send).toHaveBeenCalled();
    expect(stock.release).toHaveBeenCalled();
  });

  it('rejects missing order', async () => {
    orderRepo.findById.mockResolvedValue(null);

    await expect(
      service.cancelAsActor('buyer-1', [UserRole.BUYER], 'x', 'Gone'),
    ).rejects.toBeInstanceOf(OrderNotFoundException);
  });
});
