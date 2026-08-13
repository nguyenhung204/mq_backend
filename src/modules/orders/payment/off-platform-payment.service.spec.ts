import { OrderStatus } from '../../../common/constants/order-status';
import { PaymentMethod } from '../../../common/constants/payment-method';
import { UserRole } from '../../../common/constants/user-role';
import { UserStatus } from '../../../common/constants/user-status';
import {
  OrderNotFoundException,
  OrderPaymentMethodInvalidException,
  OrderPaymentNotPendingException,
  OrderPaymentProofRequiredException,
} from '../../../common/errors/domain.exceptions';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { OffPlatformPaymentService } from './off-platform-payment.service';

describe('OffPlatformPaymentService', () => {
  const dataSource = {
    transaction: jest.fn(),
  };
  const orderRepo = {
    findById: jest.fn(),
    save: jest.fn(async (o: unknown) => o),
  };
  const itemRepo = { findByOrderId: jest.fn().mockResolvedValue([]) };
  const historyRepo = { insert: jest.fn() };
  const proofImages = {
    upload: jest.fn(),
    deleteByUrl: jest.fn(),
  };
  const access = {
    assertResourceAccess: jest.fn().mockResolvedValue(undefined),
    requireAllScope: jest.fn(),
  };
  const orderNotify = {
    toUser: jest.fn(),
    toUsers: jest.fn(),
    toShopOwner: jest.fn(),
  };
  const usersService = {
    findActiveByRole: jest.fn().mockResolvedValue([]),
  };
  const audit = { info: jest.fn(), error: jest.fn() };

  const service = new OffPlatformPaymentService(
    dataSource as never,
    orderRepo as never,
    itemRepo as never,
    historyRepo as never,
    proofImages as never,
    access as never,
    orderNotify as never,
    usersService as never,
    audit as never,
  );

  const seller: AuthUser = {
    id: 'seller-1',
    email: 's@example.com',
    roles: [UserRole.SELLER],
    status: UserStatus.ACTIVE,
  };

  const pendingOrder = {
    id: 'order-1',
    code: 'ORD-1',
    buyerId: 'buyer-1',
    shopId: 'shop-1',
    status: OrderStatus.PENDING,
    paymentMethod: PaymentMethod.OFF_PLATFORM,
    paymentProofUrl: 'https://cdn.example.com/proof.jpg',
    paymentRejectedReason: null as string | null,
    paymentEscalatedAt: null as Date | null,
    paidAt: null as Date | null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    access.assertResourceAccess.mockResolvedValue(undefined);
    itemRepo.findByOrderId.mockResolvedValue([]);
  });

  it('sellerConfirmPaid rejects when proof missing', async () => {
    orderRepo.findById.mockResolvedValue({
      ...pendingOrder,
      paymentProofUrl: null,
    });

    await expect(service.sellerConfirmPaid(seller, 'order-1')).rejects.toBeInstanceOf(
      OrderPaymentProofRequiredException,
    );
  });

  it('sellerConfirmPaid rejects MOCK payment method', async () => {
    orderRepo.findById.mockResolvedValue({
      ...pendingOrder,
      paymentMethod: PaymentMethod.MOCK,
    });

    await expect(service.sellerConfirmPaid(seller, 'order-1')).rejects.toBeInstanceOf(
      OrderPaymentMethodInvalidException,
    );
  });

  it('sellerConfirmPaid rejects non-PENDING order', async () => {
    orderRepo.findById.mockResolvedValue({
      ...pendingOrder,
      status: OrderStatus.PAID,
    });

    await expect(service.sellerConfirmPaid(seller, 'order-1')).rejects.toBeInstanceOf(
      OrderPaymentNotPendingException,
    );
  });

  it('sellerConfirmPaid marks PAID and writes history', async () => {
    orderRepo.findById.mockResolvedValue({ ...pendingOrder });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock; save: jest.Mock }) => Promise<unknown>) => {
        const locked = { ...pendingOrder };
        const manager = {
          findOne: jest.fn().mockResolvedValue(locked),
          save: jest.fn(async (_e: unknown, o: typeof locked) => o),
        };
        return fn(manager);
      },
    );

    const result = await service.sellerConfirmPaid(seller, 'order-1');

    expect(result.data.status).toBe(OrderStatus.PAID);
    expect(historyRepo.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        orderId: 'order-1',
        fromStatus: OrderStatus.PENDING,
        toStatus: OrderStatus.PAID,
        actorId: seller.id,
      }),
      expect.anything(),
    );
    expect(orderNotify.toUser).toHaveBeenCalledWith(
      'buyer-1',
      'Payment confirmed',
      expect.stringContaining('ORD-1'),
      'ORDER_PAYMENT_CONFIRMED',
      expect.objectContaining({ orderId: 'order-1' }),
    );
  });

  it('sellerRejectPaid stores reason and keeps proof for buyer', async () => {
    orderRepo.findById.mockResolvedValue({ ...pendingOrder });

    const result = await service.sellerRejectPaid(
      seller,
      'order-1',
      '  Amount mismatch  ',
    );

    expect(orderRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentRejectedReason: 'Amount mismatch',
        paymentProofUrl: pendingOrder.paymentProofUrl,
        status: OrderStatus.PENDING,
      }),
    );
    expect(result.message).toMatch(/rejected/i);
  });

  it('rejects missing order', async () => {
    orderRepo.findById.mockResolvedValue(null);
    await expect(service.sellerConfirmPaid(seller, 'missing')).rejects.toBeInstanceOf(
      OrderNotFoundException,
    );
  });
});
