import { OrderStatus } from '../../../common/constants/order-status';
import { RmaStatus } from '../../../common/constants/rma-status';
import { UserRole } from '../../../common/constants/user-role';
import {
  ForbiddenActionException,
  RmaAlreadyExistsException,
  RmaNotAllowedException,
  RmaWindowExpiredException,
} from '../../../common/errors/domain.exceptions';
import { RmaService } from './rma.service';

describe('RmaService', () => {
  const dataSource = {
    transaction: jest.fn(),
  };
  const rmaRepo = {
    findById: jest.fn(),
    findActiveByOrderId: jest.fn(),
    insert: jest.fn(),
    save: jest.fn(async (r: unknown) => r),
    list: jest.fn(),
  };
  const orderRepo = {
    findById: jest.fn(),
    findByIds: jest.fn().mockResolvedValue([]),
    save: jest.fn(async (o: unknown) => o),
  };
  const historyRepo = { insert: jest.fn() };
  const evidenceImages = {
    uploadMany: jest.fn(),
    deleteUrls: jest.fn(),
  };
  const usersService = {
    findActiveByShopAndRole: jest.fn().mockResolvedValue([{ id: 'cs-1' }]),
    findActiveByRole: jest.fn().mockResolvedValue([{ id: 'acc-1' }]),
    findByIds: jest.fn().mockResolvedValue([]),
  };
  const orderNotify = {
    toUser: jest.fn(),
    toUsers: jest.fn(),
    toShopOwner: jest.fn(),
  };
  const access = {
    requirePermission: jest.fn(),
    requireReviewScope: jest.fn(),
    assertResourceAccess: jest.fn(),
  };
  const audit = { info: jest.fn(), error: jest.fn() };
  const shopsRepository = {
    findByIds: jest.fn().mockResolvedValue([]),
  };
  const events = { emit: jest.fn() };

  const service = new RmaService(
    dataSource as never,
    rmaRepo as never,
    orderRepo as never,
    historyRepo as never,
    evidenceImages as never,
    usersService as never,
    orderNotify as never,
    access as never,
    audit as never,
    shopsRepository as never,
    events as never,
  );

  const deliveredOrder = {
    id: 'order-1',
    code: 'ORD-1',
    buyerId: 'buyer-1',
    shopId: 'shop-1',
    status: OrderStatus.DELIVERED,
    deliveredAt: new Date(),
  };

  const pendingRma = {
    id: 'rma-1',
    orderId: 'order-1',
    buyerId: 'buyer-1',
    shopId: 'shop-1',
    status: RmaStatus.PENDING,
    reason: 'Broken',
    evidenceUrls: [] as string[],
    bankInfo: {
      bankName: 'VCB',
      accountNumber: '123',
      accountName: 'A',
    },
    reviewerId: null as string | null,
    reviewNote: null as string | null,
    decidedAt: null as Date | null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    rmaRepo.findActiveByOrderId.mockResolvedValue(null);
    rmaRepo.insert.mockResolvedValue({ ...pendingRma });
    orderRepo.findById.mockResolvedValue({ ...deliveredOrder });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({ ...deliveredOrder }),
        };
        return fn(manager);
      },
    );
  });

  it('creates RMA for delivered order within window and notifies seller+CS', async () => {
    const result = await service.create(
      'buyer-1',
      [UserRole.BUYER],
      'order-1',
      {
        reason: 'Broken item',
        bankInfo: pendingRma.bankInfo,
      },
    );

    expect(result.data.status).toBe(RmaStatus.PENDING);
    expect(orderNotify.toShopOwner).toHaveBeenCalledWith(
      'shop-1',
      'New RMA request',
      expect.stringContaining('ORD-1'),
      'RMA_NEW',
      expect.objectContaining({
        orderId: 'order-1',
        shopId: 'shop-1',
        rmaId: expect.any(String),
      }),
    );
    expect(orderNotify.toUsers).toHaveBeenCalledWith(
      ['cs-1'],
      'New RMA request',
      expect.stringContaining('ORD-1'),
      'RMA_NEW',
      expect.objectContaining({
        orderId: 'order-1',
        shopId: 'shop-1',
      }),
    );
  });

  it('rejects create when order is not delivered', async () => {
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...deliveredOrder,
            status: OrderStatus.SHIPPED,
            deliveredAt: null,
          }),
        };
        return fn(manager);
      },
    );

    await expect(
      service.create('buyer-1', [UserRole.BUYER], 'order-1', {
        reason: 'Broken item',
        bankInfo: pendingRma.bankInfo,
      }),
    ).rejects.toBeInstanceOf(RmaNotAllowedException);
  });

  it('rejects create when RMA window expired', async () => {
    const old = new Date();
    old.setUTCDate(old.getUTCDate() - 8);
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...deliveredOrder,
            deliveredAt: old,
          }),
        };
        return fn(manager);
      },
    );

    await expect(
      service.create('buyer-1', [UserRole.BUYER], 'order-1', {
        reason: 'Broken item',
        bankInfo: pendingRma.bankInfo,
      }),
    ).rejects.toBeInstanceOf(RmaWindowExpiredException);
  });

  it('rejects create when active RMA exists', async () => {
    rmaRepo.findActiveByOrderId.mockResolvedValue({ ...pendingRma });

    await expect(
      service.create('buyer-1', [UserRole.BUYER], 'order-1', {
        reason: 'Broken item',
        bankInfo: pendingRma.bankInfo,
      }),
    ).rejects.toBeInstanceOf(RmaAlreadyExistsException);
  });

  it('rejects create by non-buyer', async () => {
    await expect(
      service.create('other', [UserRole.BUYER], 'order-1', {
        reason: 'Broken item',
        bankInfo: pendingRma.bankInfo,
      }),
    ).rejects.toBeInstanceOf(ForbiddenActionException);
  });

  it('returns admin RMA detail with order fields', async () => {
    rmaRepo.findById.mockResolvedValue({ ...pendingRma });
    orderRepo.findById.mockResolvedValue({ ...deliveredOrder });
    usersService.findByIds.mockResolvedValue([{ id: 'buyer-1', fullName: 'Test Buyer' }]);
    shopsRepository.findByIds.mockResolvedValue([{ id: 'shop-1', name: 'Test Shop' }]);

    const result = await service.getAdminById([UserRole.ADMIN], 'rma-1');

    expect(access.requireReviewScope).toHaveBeenCalled();
    expect(result.data.id).toBe('rma-1');
    expect(result.data.orderName).toBe('ORD-1');
    expect(result.data.buyerName).toBe('Test Buyer');
    expect(result.data.shopName).toBe('Test Shop');
    expect(result.data.orderStatus).toBe(OrderStatus.DELIVERED);
    expect(result.data.bankInfo.bankName).toBe('VCB');
  });

  it('approves RMA and sets order REFUND_APPROVED', async () => {
    rmaRepo.findById.mockResolvedValue({ ...pendingRma });

    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest
            .fn()
            .mockResolvedValueOnce({ ...pendingRma })
            .mockResolvedValueOnce({ ...deliveredOrder }),
        };
        return fn(manager);
      },
    );

    const result = await service.approve(
      'acc-1',
      [UserRole.ACCOUNTANT],
      'rma-1',
      'ok',
    );

    expect(access.requireReviewScope).toHaveBeenCalled();
    expect(result.data.status).toBe(RmaStatus.APPROVED);
    expect(orderRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ status: OrderStatus.REFUND_APPROVED }),
      expect.anything(),
    );
    expect(historyRepo.insert).toHaveBeenCalled();
    expect(orderNotify.toUser).toHaveBeenCalledWith(
      'buyer-1',
      'RMA approved',
      expect.stringContaining('ORD-1'),
      'RMA_APPROVED',
      expect.objectContaining({
        orderId: 'order-1',
        shopId: 'shop-1',
        rmaId: 'rma-1',
      }),
    );
  });

  it('rejects RMA without changing order status', async () => {
    rmaRepo.findById.mockResolvedValue({ ...pendingRma });
    orderRepo.findById.mockResolvedValue({ ...deliveredOrder });

    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({ ...pendingRma }),
        };
        return fn(manager);
      },
    );

    const result = await service.reject(
      'admin-1',
      [UserRole.ADMIN],
      'rma-1',
      'Not eligible',
    );

    expect(result.data.status).toBe(RmaStatus.REJECTED);
    expect(orderRepo.save).not.toHaveBeenCalled();
  });

  it('marks approved RMA as refunded and closes it', async () => {
    const approvedRma = { ...pendingRma, status: RmaStatus.APPROVED };
    const refundApprovedOrder = {
      ...deliveredOrder,
      status: OrderStatus.REFUND_APPROVED,
    };
    rmaRepo.findById.mockResolvedValue(approvedRma);

    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest
            .fn()
            .mockResolvedValueOnce({ ...approvedRma })
            .mockResolvedValueOnce({ ...refundApprovedOrder }),
        };
        return fn(manager);
      },
    );

    const result = await service.markRefunded(
      'acc-1',
      [UserRole.ACCOUNTANT],
      'rma-1',
      'Transferred',
    );

    expect(result.data.status).toBe(RmaStatus.CLOSED);
    expect(result.data.orderStatus).toBe(OrderStatus.REFUNDED);
    expect(orderRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ status: OrderStatus.REFUNDED }),
      expect.anything(),
    );
    expect(historyRepo.insert).toHaveBeenCalledWith(
      expect.objectContaining({ toStatus: OrderStatus.REFUNDED }),
      expect.anything(),
    );
    expect(orderNotify.toUser).toHaveBeenCalledWith(
      'buyer-1',
      'Refund completed',
      expect.stringContaining('bank account'),
      'RMA_REFUND_COMPLETED',
      expect.objectContaining({
        orderId: 'order-1',
        shopId: 'shop-1',
        rmaId: 'rma-1',
      }),
    );
  });

  it('advances approved RMA through return shipped', async () => {
    const approvedRma = { ...pendingRma, status: RmaStatus.APPROVED };
    rmaRepo.findById.mockResolvedValue(approvedRma);
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({ ...approvedRma }),
        };
        return fn(manager);
      },
    );

    const result = await service.markReturnShipped(
      'buyer-1',
      [UserRole.BUYER],
      'rma-1',
      'Tracking ABC',
    );

    expect(result.data.status).toBe(RmaStatus.RETURN_SHIPPED);
    expect(access.assertResourceAccess).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'buyer-1',
        buyerId: 'buyer-1',
        shopId: 'shop-1',
      }),
    );
    expect(rmaRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: RmaStatus.RETURN_SHIPPED,
        reviewNote: 'Tracking ABC',
      }),
      expect.anything(),
    );
  });

  it('forbids approve without review scope', async () => {
    access.requireReviewScope.mockImplementation(() => {
      throw new ForbiddenActionException();
    });

    await expect(
      service.approve('buyer-1', [UserRole.BUYER], 'rma-1'),
    ).rejects.toBeInstanceOf(ForbiddenActionException);
  });
});
