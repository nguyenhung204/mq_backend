import { OrderStatus } from '../../../common/constants/order-status';
import { PaymentMethod } from '../../../common/constants/payment-method';
import { UserRole } from '../../../common/constants/user-role';
import { UserStatus } from '../../../common/constants/user-status';
import {
  ForbiddenActionException,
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
    tryDeleteByUrl: jest.fn(),
  };
  const proofFiles = {
    record: jest.fn().mockResolvedValue(undefined),
    reclassifyPaymentToHistory: jest.fn().mockResolvedValue(undefined),
  };
  const access = {
    hideFromStrangers: jest.fn(),
    assertResourceAccess: jest.fn().mockResolvedValue(undefined),
    requireAllScope: jest.fn(),
  };
  const orderNotify = {
    toUser: jest.fn(),
    toUsers: jest.fn(),
    toShopOwner: jest.fn(),
    dispatch: jest.fn(),
  };
  const audit = { info: jest.fn(), error: jest.fn() };

  const service = new OffPlatformPaymentService(
    dataSource as never,
    orderRepo as never,
    itemRepo as never,
    historyRepo as never,
    proofImages as never,
    proofFiles as never,
    access as never,
    orderNotify as never,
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
    paymentProofUploadedAt: new Date('2026-08-01T00:00:00.000Z'),
    paymentFirstProofAt: new Date('2026-08-01T00:00:00.000Z'),
    paymentRejectedReason: null as string | null,
    paymentRejectCount: 0,
    paymentDisputeReason: null as string | null,
    paymentProofHistory: [] as Array<{
      url: string;
      uploadedAt: string;
      rejectedReason?: string | null;
    }>,
    paymentEscalatedAt: null as Date | null,
    paidAt: null as Date | null,
  };

  /** Locked re-read inside the transaction returns a fresh copy of the "DB" row. */
  const managerSave = jest.fn(async (_e: unknown, o: unknown) => o);

  beforeEach(() => {
    jest.clearAllMocks();
    managerSave.mockImplementation(async (_e: unknown, o: unknown) => o);
    dataSource.transaction.mockImplementation(
      async (fn: (m: unknown) => Promise<unknown>) =>
        fn({
          findOne: jest.fn(async () => {
            const row = await orderRepo.findById();
            return row ? { ...row } : null;
          }),
          save: managerSave,
        }),
    );
    access.assertResourceAccess.mockResolvedValue(undefined);
    itemRepo.findByOrderId.mockResolvedValue([]);
  });

  it('MQ-01: a manual order is confirmed without a bill, by the seller and by staff', async () => {
    const manual = { ...pendingOrder, paymentProofUrl: null, manualCompletedAt: new Date('2026-08-03T00:00:00.000Z') };
    orderRepo.findById.mockResolvedValue(manual);
    expect((await service.sellerConfirmPaid(seller, 'order-1')).data.status).toBe(OrderStatus.PAID);
    expect((await service.adminForcePaid(seller, 'order-1')).data.status).toBe(OrderStatus.PAID);
  });

  it('MQ-01: staff may attach a bill to a manual order only', async () => {
    orderRepo.findById.mockResolvedValue({ ...pendingOrder, paymentProofUrl: null, manualCompletedAt: null });
    await expect(service.adminUploadPaymentProof(seller, 'order-1', undefined)).rejects.toBeInstanceOf(ForbiddenActionException);
    expect(proofImages.upload).not.toHaveBeenCalled();
    orderRepo.findById.mockResolvedValue({ ...pendingOrder, paymentProofUrl: null, manualCompletedAt: new Date() });
    proofImages.upload.mockResolvedValue('https://cdn.example.com/new.jpg');
    const res = await service.adminUploadPaymentProof(seller, 'order-1', {} as never);
    expect(res.data.paymentProofUrl).toBe('https://cdn.example.com/new.jpg');
    expect(access.requireAllScope).toHaveBeenCalledWith(seller.roles, 'FORCE_ORDER_PAYMENT');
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
    expect(orderNotify.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'ORDER_PAYMENT_CONFIRMED',
        context: expect.objectContaining({
          buyerId: 'buyer-1',
          shopId: 'shop-1',
          skipUserId: 'seller-1',
        }),
      }),
    );
  });

  it('sellerRejectPaid stores reason and keeps proof for buyer', async () => {
    orderRepo.findById.mockResolvedValue({ ...pendingOrder });

    const result = await service.sellerRejectPaid(
      seller,
      'order-1',
      '  Amount mismatch  ',
    );

    expect(managerSave).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        paymentRejectedReason: 'Amount mismatch',
        paymentProofUrl: pendingOrder.paymentProofUrl,
        status: OrderStatus.PENDING,
      }),
    );
    expect(result.message).toMatch(/rejected/i);
    expect(result.data.paymentRejectCount).toBe(1);
  });

  it('does not reset first-proof clock or delete previous bill on re-upload', async () => {
    const firstAt = new Date('2026-08-01T00:00:00.000Z');
    const escalatedAt = new Date('2026-08-03T00:00:00.000Z');
    orderRepo.findById.mockResolvedValue({
      ...pendingOrder,
      paymentFirstProofAt: firstAt,
      paymentEscalatedAt: escalatedAt,
      paymentRejectedReason: 'Blurry',
    });
    proofImages.upload.mockResolvedValue('https://cdn.example.com/proof-2.jpg');

    const result = await service.uploadPaymentProof(
      'buyer-1',
      'order-1',
      { buffer: Buffer.from('x') } as Express.Multer.File,
    );

    expect(proofImages.deleteByUrl).not.toHaveBeenCalled();
    expect(proofFiles.reclassifyPaymentToHistory).toHaveBeenCalledWith(
      pendingOrder.paymentProofUrl,
    );
    expect(proofFiles.record).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://cdn.example.com/proof-2.jpg',
        orderId: 'order-1',
      }),
    );
    expect(managerSave).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        paymentFirstProofAt: firstAt,
        paymentEscalatedAt: escalatedAt,
        paymentRejectedReason: null,
        paymentProofUrl: 'https://cdn.example.com/proof-2.jpg',
      }),
    );
    expect(result.data.paymentProofHistory).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          url: pendingOrder.paymentProofUrl,
          rejectedReason: 'Blurry',
        }),
      ]),
    );
  });

  it('a re-upload of a rejected bill (seller OR staff reject, escalated or not) stamps paymentReuploadedAt; a plain replacement does not', async () => {
    proofImages.upload.mockResolvedValue('https://cdn.example.com/proof-3.jpg');
    const file = { buffer: Buffer.from('x') } as Express.Multer.File;
    const cases: Array<[string, Record<string, unknown>, boolean]> = [
      ['seller reject', { paymentRejectedReason: 'Blurry', paymentRejectCount: 1 }, true],
      ['staff reject (count stays 0), escalated', { paymentRejectedReason: 'Wrong amount', paymentRejectCount: 0, paymentEscalatedAt: new Date('2026-08-03T00:00:00Z') }, true],
      ['no rejection on record', { paymentRejectedReason: null, paymentRejectCount: 0 }, false],
    ];
    for (const [label, over, stamped] of cases) {
      managerSave.mockClear();
      orderRepo.findById.mockResolvedValue({ ...pendingOrder, paymentFirstProofAt: new Date('2026-08-01T00:00:00Z'), ...over });
      await service.uploadPaymentProof('buyer-1', 'order-1', file);
      const saved = managerSave.mock.calls[0][1] as { paymentReuploadedAt?: Date | null };
      expect({ label, stamped: saved.paymentReuploadedAt instanceof Date }).toEqual({ label, stamped });
    }
  });

  it('auto-escalates and notifies Admin/CS on the second seller reject', async () => {
    orderRepo.findById.mockResolvedValue({
      ...pendingOrder,
      paymentRejectCount: 1,
    });

    await service.sellerRejectPaid(seller, 'order-1', 'Still wrong');

    expect(orderNotify.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'ORDER_PAYMENT_ESCALATED',
        meta: expect.objectContaining({ orderId: 'order-1', orderCode: 'ORD-1' }),
      }),
    );
  });

  it('forbids seller reject after escalation', async () => {
    orderRepo.findById.mockResolvedValue({
      ...pendingOrder,
      paymentEscalatedAt: new Date(),
    });

    await expect(
      service.sellerRejectPaid(seller, 'order-1', 'No'),
    ).rejects.toBeInstanceOf(ForbiddenActionException);
  });

  it('buyer dispute notifies Admin/CS with ORDER_PAYMENT_DISPUTED', async () => {
    orderRepo.findById.mockResolvedValue({
      ...pendingOrder,
      paymentRejectedReason: 'Amount mismatch',
    });

    const result = await service.buyerDisputePayment(
      'buyer-1',
      'order-1',
      'I transferred the correct amount',
    );

    expect(result.data.paymentEscalatedAt).toBeTruthy();
    expect(result.data.paymentDisputeReason).toBe(
      'I transferred the correct amount',
    );
    expect(orderNotify.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'ORDER_PAYMENT_DISPUTED',
        meta: expect.objectContaining({ orderId: 'order-1', orderCode: 'ORD-1' }),
        context: expect.objectContaining({
          buyerId: 'buyer-1',
          skipUserId: 'buyer-1',
        }),
      }),
    );
  });

  it('does not re-notify when buyer disputes twice', async () => {
    orderRepo.findById.mockResolvedValue({
      ...pendingOrder,
      paymentRejectedReason: 'Amount mismatch',
      paymentDisputeReason: 'Already sent',
      paymentEscalatedAt: new Date(),
    });

    await service.buyerDisputePayment('buyer-1', 'order-1', 'Again');

    expect(orderNotify.dispatch).not.toHaveBeenCalled();
  });

  it('adminForcePaid notifies buyer and owner but skips the admin actor', async () => {
    const admin: AuthUser = {
      id: 'admin-1',
      email: 'admin@example.com',
      roles: [UserRole.ADMIN],
      status: UserStatus.ACTIVE,
    };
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

    await service.adminForcePaid(admin, 'order-1');

    expect(orderNotify.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'ORDER_PAYMENT_CONFIRMED',
        context: expect.objectContaining({
          buyerId: 'buyer-1',
          shopId: 'shop-1',
          skipUserId: 'admin-1',
        }),
      }),
    );
  });

  it('rejects missing order', async () => {
    orderRepo.findById.mockResolvedValue(null);
    await expect(service.sellerConfirmPaid(seller, 'missing')).rejects.toBeInstanceOf(
      OrderNotFoundException,
    );
  });
});
