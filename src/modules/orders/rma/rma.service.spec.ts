import { OrderStatus } from '../../../common/constants/order-status';
import { refundCaseRecorderStub } from '../../../common/testing/refund-case-recorder.stub';
import { ORDER_REFUNDED_EVENT } from '../../../common/constants/order-events';
import { RmaStatus } from '../../../common/constants/rma-status';
import { UserRole } from '../../../common/constants/user-role';
import {
  ForbiddenActionException,
  RmaAlreadyExistsException,
  RmaNotAllowedException,
  RmaEscalationRequiredException,
  RmaNotPendingException,
  RmaWindowExpiredException,
} from '../../../common/errors/domain.exceptions';
import { RmaService } from './rma.service';

describe('RmaService (seller-first)', () => {
  const dataSource = {
    transaction: jest.fn(),
  };
  const rmaRepo = {
    findById: jest.fn(),
    findActiveByOrderId: jest.fn(),
    sumCompletedRefundCents: jest.fn().mockResolvedValue(0),
    insert: jest.fn(),
    save: jest.fn(async (r: unknown) => r),
    patchIf: jest.fn().mockResolvedValue(1),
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
    uploadRefundProof: jest.fn(),
    tryDeleteUrls: jest.fn(),
  };
  const proofFiles = {
    record: jest.fn().mockResolvedValue(undefined),
    recordMany: jest.fn().mockResolvedValue(undefined),
    deleteByUrls: jest.fn().mockResolvedValue(undefined),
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
    dispatch: jest.fn(),
  };
  const access = {
    requirePermission: jest.fn(),
    requireReviewScope: jest.fn(),
    hideFromStrangers: jest.fn(),
    assertResourceAccess: jest.fn().mockResolvedValue(undefined),
    assertStaffShopConfinement: jest.fn().mockResolvedValue(undefined),
    resolveStaffListShopId: jest.fn().mockResolvedValue(null),
    resolveListFilter: jest.fn().mockResolvedValue({ shopId: 'shop-1' }),
  };
  const audit = { info: jest.fn(), error: jest.fn() };
  const shopsRepository = {
    findByIds: jest.fn().mockResolvedValue([]),
  };
  const events = { emit: jest.fn() };
  const salesEligibility = {
    markEligibleIfReady: jest.fn().mockResolvedValue(false),
    clearOnRefund: jest.fn().mockResolvedValue(undefined),
  };

  const service = new RmaService(
    dataSource as never,
    rmaRepo as never,
    orderRepo as never,
    historyRepo as never,
    evidenceImages as never,
    proofFiles as never,
    usersService as never,
    orderNotify as never,
    access as never,
    audit as never,
    shopsRepository as never,
    events as never,
    salesEligibility as never,
    refundCaseRecorderStub() as never,
  );

  const deliveredOrder = {
    id: 'order-1',
    code: 'ORD-1',
    buyerId: 'buyer-1',
    shopId: 'shop-1',
    status: OrderStatus.DELIVERED,
    deliveredAt: new Date(),
    total: '100.00',
  };

  const baseRma = {
    id: 'rma-1',
    orderId: 'order-1',
    buyerId: 'buyer-1',
    shopId: 'shop-1',
    status: RmaStatus.REQUESTED,
    reason: 'Broken',
    evidenceUrls: [] as string[],
    bankInfo: {
      bankName: 'VCB',
      accountNumber: '123',
      accountName: 'A',
    },
    refundAmount: null as string | null,
    refundCurrency: null as string | null,
    reviewerId: null as string | null,
    reviewNote: null as string | null,
    decidedAt: null as Date | null,
    returnTrackingCode: null as string | null,
    returnCarrier: null as string | null,
    returnShippedAt: null as Date | null,
    returnReceivedAt: null as Date | null,
    inspectionNote: null as string | null,
    disputeReason: null as string | null,
    disputedAt: null as Date | null,
    statusChangedAt: new Date(),
    escalatedAt: null as Date | null,
    refundProofUrl: null as string | null,
    refundProofUploadedAt: null as Date | null,
    refundProofPurgedAt: null as Date | null,
    evidencePurgedCount: 0,
    goodsReturnTrackingCode: null as string | null,
    goodsReturnCarrier: null as string | null,
    goodsReturnShippedAt: null as Date | null,
    goodsReturnConfirmedAt: null as Date | null,
    goodsReturnIssueNote: null as string | null,
    goodsReturnIssueAt: null as Date | null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    // clearAllMocks keeps implementations: undo the mockRejectedValue some
    // tests install so test order cannot matter
    access.assertResourceAccess.mockResolvedValue(undefined);
    rmaRepo.findActiveByOrderId.mockResolvedValue(null);
    rmaRepo.sumCompletedRefundCents.mockResolvedValue(0);
    rmaRepo.insert.mockResolvedValue({ ...baseRma });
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

  it('creates RMA as REQUESTED and notifies seller+CS', async () => {
    const result = await service.create(
      'buyer-1',
      [UserRole.BUYER],
      'order-1',
      {
        reason: 'Broken item',
        bankInfo: baseRma.bankInfo,
      },
    );

    expect(rmaRepo.insert).toHaveBeenCalled();
    expect(result.data.status).toBe(RmaStatus.REQUESTED);
    expect(orderNotify.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'RMA_NEW',
        context: expect.objectContaining({
          shopId: deliveredOrder.shopId,
          buyerId: 'buyer-1',
          skipUserId: 'buyer-1',
        }),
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
        bankInfo: baseRma.bankInfo,
      }),
    ).rejects.toBeInstanceOf(RmaNotAllowedException);
  });

  it('rejects create when RMA window expired', async () => {
    const old = new Date();
    old.setUTCDate(old.getUTCDate() - 10);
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
        bankInfo: baseRma.bankInfo,
      }),
    ).rejects.toBeInstanceOf(RmaWindowExpiredException);
  });

  it('rejects create when active RMA exists', async () => {
    rmaRepo.findActiveByOrderId.mockResolvedValue({ ...baseRma });
    await expect(
      service.create('buyer-1', [UserRole.BUYER], 'order-1', {
        reason: 'Broken item',
        bankInfo: baseRma.bankInfo,
      }),
    ).rejects.toBeInstanceOf(RmaAlreadyExistsException);
  });

  it('rejects create by non-buyer', async () => {
    await expect(
      service.create('other', [UserRole.BUYER], 'order-1', {
        reason: 'Broken item',
        bankInfo: baseRma.bankInfo,
      }),
    ).rejects.toBeInstanceOf(ForbiddenActionException);
  });

  it('seller approves REQUESTED → APPROVED + order REFUND_APPROVED', async () => {
    rmaRepo.findById.mockResolvedValue({ ...baseRma });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest
            .fn()
            .mockResolvedValueOnce({ ...baseRma })
            .mockResolvedValueOnce({ ...deliveredOrder }),
        };
        return fn(manager);
      },
    );

    const result = await service.approve(
      'seller-1',
      [UserRole.SELLER],
      'rma-1',
      'ok',
    );

    expect(result.data.status).toBe(RmaStatus.APPROVED);
    expect(orderRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ status: OrderStatus.REFUND_APPROVED }),
      expect.anything(),
    );
    expect(access.assertResourceAccess).toHaveBeenCalled();
  });

  it('S4: the accountant notification masks the buyer account number', async () => {
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      bankInfo: {
        bankName: 'VCB',
        accountNumber: '9704123412341234',
        accountName: 'A',
      },
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) =>
        fn({
          findOne: jest
            .fn()
            .mockResolvedValueOnce({
              ...baseRma,
              bankInfo: {
                bankName: 'VCB',
                accountNumber: '9704123412341234',
                accountName: 'A',
              },
            })
            .mockResolvedValueOnce({
              ...deliveredOrder,
              currency: 'TWD',
              displayCurrency: 'VND',
              displayTotal: '80000.00',
              fxRate: '800.00000000',
            }),
        }),
    );
    await service.approve('seller-1', [UserRole.SELLER], 'rma-1');
    const bodies = orderNotify.dispatch.mock.calls.map(
      (c) => c[0].context.body as string,
    );
    const bank = bodies.find((b) => b.includes('refund via bank'))!;
    expect(bank).toContain('****1234');
    expect(bank).not.toContain('9704123412341234');
    // the order's currency at its locked rate, plus the TWD figure for the accountant who transfers
    expect(bank).toMatch(/\(amount 80000 VND = \d+ TWD\)/);
    const notice = orderNotify.dispatch.mock.calls
      .map((c) => c[0])
      .find((n) => n.type === 'RMA_APPROVED_EXTERNAL_REFUND')!;
    expect(notice.meta.refundAmount).toMatch(/^80000 VND = \d+ TWD$/);
  });

  it('S3: approve records the order total as refundAmount without touching a wallet', async () => {
    rmaRepo.findById.mockResolvedValue({ ...baseRma });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest
            .fn()
            .mockResolvedValueOnce({ ...baseRma })
            .mockResolvedValueOnce({
              ...deliveredOrder,
              total: '1234.50',
              currency: 'TWD',
            }),
        };
        return fn(manager);
      },
    );
    const result = await service.approve(
      'seller-1',
      [UserRole.SELLER],
      'rma-1',
    );
    expect(result.data.refundAmount).toBe('1234.50');
    expect(result.data.refundCurrency).toBe('TWD');
  });

  it('S3: markRefundSent fills refundAmount for legacy rows that have none', async () => {
    const pending = {
      ...baseRma,
      status: RmaStatus.REFUND_PENDING,
      refundProofUrl: 'https://cdn.example.com/refund.webp',
      refundAmount: null,
    };
    rmaRepo.findById.mockResolvedValue({ ...pending });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest
            .fn()
            .mockResolvedValueOnce({ ...pending })
            .mockResolvedValueOnce({
              ...deliveredOrder,
              total: '99.00',
              currency: 'TWD',
            }),
        };
        return fn(manager);
      },
    );
    const result = await service.markRefundSent(
      'seller-1',
      [UserRole.SELLER],
      'rma-1',
    );
    expect(result.data.refundAmount).toBe('99.00');
    expect(result.data.refundCurrency).toBe('TWD');
  });

  it('S3: completing a legacy RMA with no recorded amount fills it from the order', async () => {
    const sent = {
      ...baseRma,
      status: RmaStatus.REFUND_SENT,
      refundAmount: null,
    };
    rmaRepo.findById.mockResolvedValue({ ...sent });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) =>
        fn({
          findOne: jest
            .fn()
            .mockResolvedValueOnce({ ...sent })
            .mockResolvedValueOnce({
              ...deliveredOrder,
              status: OrderStatus.REFUND_APPROVED,
              total: '250.00',
              currency: 'TWD',
            }),
        }),
    );
    const result = await service.confirmCompleted(
      'buyer-1',
      [UserRole.BUYER],
      'rma-1',
    );
    expect(result.data.refundAmount).toBe('250.00');
    expect(result.data.refundCurrency).toBe('TWD');
  });

  it('S3: markRefundSent keeps an amount recorded at approve time', async () => {
    const pending = {
      ...baseRma,
      status: RmaStatus.REFUND_PENDING,
      refundProofUrl: 'https://cdn.example.com/refund.webp',
      refundAmount: '10.00',
      refundCurrency: 'TWD',
    };
    rmaRepo.findById.mockResolvedValue({ ...pending });
    const findOne = jest.fn().mockResolvedValueOnce({ ...pending });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) =>
        fn({ findOne }),
    );
    const result = await service.markRefundSent(
      'seller-1',
      [UserRole.SELLER],
      'rma-1',
    );
    expect(result.data.refundAmount).toBe('10.00');
    expect(findOne).toHaveBeenCalledTimes(1);
  });

  it('seller rejects REQUESTED with reason', async () => {
    rmaRepo.findById.mockResolvedValue({ ...baseRma });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({ ...baseRma }),
        };
        return fn(manager);
      },
    );

    const result = await service.reject(
      'seller-1',
      [UserRole.SELLER],
      'rma-1',
      'Not eligible',
    );
    expect(result.data.status).toBe(RmaStatus.REJECTED);
  });

  it('buyer ships return with tracking → RETURN_SHIPPED', async () => {
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.APPROVED,
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...baseRma,
            status: RmaStatus.APPROVED,
          }),
        };
        return fn(manager);
      },
    );

    const result = await service.markReturnShipped(
      'buyer-1',
      [UserRole.BUYER],
      'rma-1',
      { trackingCode: 'TRACK-1', carrier: 'VNPost' },
    );
    expect(result.data.status).toBe(RmaStatus.RETURN_SHIPPED);
    expect(result.data.returnTrackingCode).toBe('TRACK-1');
  });

  it('seller receive → RETURN_RECEIVED (not REFUND_PENDING)', async () => {
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.RETURN_SHIPPED,
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...baseRma,
            status: RmaStatus.RETURN_SHIPPED,
          }),
        };
        return fn(manager);
      },
    );

    const result = await service.markReturnReceived(
      'seller-1',
      [UserRole.SELLER],
      'rma-1',
    );
    expect(result.data.status).toBe(RmaStatus.RETURN_RECEIVED);
  });

  it('accept return → REFUND_PENDING; reject return → RETURN_REJECTED', async () => {
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.RETURN_RECEIVED,
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...baseRma,
            status: RmaStatus.RETURN_RECEIVED,
          }),
        };
        return fn(manager);
      },
    );

    const accepted = await service.acceptReturn(
      'seller-1',
      [UserRole.SELLER],
      'rma-1',
    );
    expect(accepted.data.status).toBe(RmaStatus.REFUND_PENDING);

    const rejected = await service.rejectReturn(
      'seller-1',
      [UserRole.SELLER],
      'rma-1',
      'Damaged by buyer',
    );
    expect(rejected.data.status).toBe(RmaStatus.RETURN_REJECTED);
  });

  it('buyer dispute → DISPUTED; admin resolve to REFUND_PENDING', async () => {
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.RETURN_REJECTED,
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...baseRma,
            status: RmaStatus.RETURN_REJECTED,
          }),
        };
        return fn(manager);
      },
    );

    const disputed = await service.openDispute(
      'buyer-1',
      [UserRole.BUYER],
      'rma-1',
      'Goods were fine',
    );
    expect(disputed.data.status).toBe(RmaStatus.DISPUTED);

    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.DISPUTED,
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...baseRma,
            status: RmaStatus.DISPUTED,
          }),
        };
        return fn(manager);
      },
    );

    const resolved = await service.resolveDispute(
      'admin-1',
      [UserRole.ADMIN],
      'rma-1',
      'REFUND_PENDING',
    );
    expect(resolved.data.status).toBe(RmaStatus.REFUND_PENDING);
  });

  it('buyer confirmCompleted → COMPLETED + order REFUNDED + emit', async () => {
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.REFUND_SENT,
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest
            .fn()
            .mockResolvedValueOnce({
              ...baseRma,
              status: RmaStatus.REFUND_SENT,
            })
            .mockResolvedValueOnce({
              ...deliveredOrder,
              status: OrderStatus.REFUND_APPROVED,
            }),
        };
        return fn(manager);
      },
    );

    const result = await service.confirmCompleted(
      'buyer-1',
      [UserRole.BUYER],
      'rma-1',
    );

    expect(result.data.status).toBe(RmaStatus.COMPLETED);
    expect(events.emit).toHaveBeenCalledWith(
      ORDER_REFUNDED_EVENT,
      expect.objectContaining({ orderId: 'order-1' }),
    );
  });

  it('force receive requires escalation', async () => {
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.RETURN_SHIPPED,
      escalatedAt: null,
    });

    await expect(
      service.markReturnReceived(
        'admin-1',
        [UserRole.ADMIN],
        'rma-1',
        undefined,
        { force: true },
      ),
    ).rejects.toMatchObject({ code: 'RMA_ESCALATION_REQUIRED' });
  });

  it('a force refund-sent without escalation has its own code; the missing refund proof keeps RMA_NOT_PENDING', async () => {
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.REFUND_PENDING,
      escalatedAt: null,
      refundProofUrl: null,
    });
    await expect(
      service.markRefundSent('admin-1', [UserRole.ADMIN], 'rma-1', undefined, { force: true }),
    ).rejects.toMatchObject({ code: 'RMA_ESCALATION_REQUIRED' });
    await expect(
      service.markRefundSent('seller-1', [UserRole.SELLER], 'rma-1', undefined),
    ).rejects.toMatchObject({ code: 'RMA_NOT_PENDING' });
  });

  it('escalateStale stamps ONLY escalated_at, guarded by the status it saw and "not escalated yet" (never a full stale save)', async () => {
    const rma = {
      ...baseRma,
      escalatedAt: null,
      status: RmaStatus.REFUND_SENT,
    };
    rmaRepo.findById.mockResolvedValue({ ...rma, escalatedAt: new Date() });
    const saved = await service.escalateStale(rma, 'Seller delayed');
    expect(rmaRepo.patchIf).toHaveBeenCalledWith(
      'rma-1',
      [RmaStatus.REFUND_SENT],
      { escalatedAt: expect.any(Date) },
      { notEscalated: true },
    );
    expect(rmaRepo.save).not.toHaveBeenCalled();
    expect(saved.escalatedAt).toBeInstanceOf(Date);
    expect(orderNotify.dispatch).toHaveBeenCalled();
    expect(audit.info).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'rma.escalate' }),
    );
  });

  it('escalateStale does nothing (no notice, no audit) when the RMA moved on since the batch was loaded', async () => {
    rmaRepo.patchIf.mockResolvedValueOnce(0);
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.COMPLETED,
    });
    const out = await service.escalateStale(
      { ...baseRma, escalatedAt: null, status: RmaStatus.REFUND_SENT },
      'Seller delayed',
    );
    expect(out.status).toBe(RmaStatus.COMPLETED);
    expect(orderNotify.dispatch).not.toHaveBeenCalled();
    expect(audit.info).not.toHaveBeenCalled();
    expect(rmaRepo.save).not.toHaveBeenCalled();
  });

  it('forbids approve without shop/review access', async () => {
    rmaRepo.findById.mockResolvedValue({ ...baseRma });
    access.assertResourceAccess.mockRejectedValue(
      new ForbiddenActionException(),
    );

    await expect(
      service.approve('buyer-1', [UserRole.BUYER], 'rma-1'),
    ).rejects.toBeInstanceOf(ForbiddenActionException);
  });

  it('allows create after REJECTED or CLOSED; blocks while in-flight', async () => {
    rmaRepo.findActiveByOrderId.mockResolvedValue(null);
    const ok = await service.create('buyer-1', [UserRole.BUYER], 'order-1', {
      reason: 'Retry after reject',
      bankInfo: baseRma.bankInfo,
    });
    expect(ok.data.status).toBe(RmaStatus.REQUESTED);

    rmaRepo.findActiveByOrderId.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.CLOSED,
    });
    // findActiveByOrderId is repo concern — service trusts it; when null after CLOSED, create works
    rmaRepo.findActiveByOrderId.mockResolvedValue(null);
    const afterClosed = await service.create(
      'buyer-1',
      [UserRole.BUYER],
      'order-1',
      {
        reason: 'Retry after closed abandon',
        bankInfo: baseRma.bankInfo,
      },
    );
    expect(afterClosed.data.status).toBe(RmaStatus.REQUESTED);

    rmaRepo.findActiveByOrderId.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.REFUND_PENDING,
    });
    await expect(
      service.create('buyer-1', [UserRole.BUYER], 'order-1', {
        reason: 'Should block',
        bankInfo: baseRma.bankInfo,
      }),
    ).rejects.toBeInstanceOf(RmaAlreadyExistsException);
  });

  it('admin reopenDispute from RETURN_REJECTED or CLOSED after inspection', async () => {
    access.requireReviewScope.mockReturnValue(undefined);
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.RETURN_REJECTED,
      inspectionNote: 'Damaged by buyer',
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...baseRma,
            status: RmaStatus.RETURN_REJECTED,
            inspectionNote: 'Damaged by buyer',
          }),
        };
        return fn(manager);
      },
    );
    const reopened = await service.reopenDispute(
      'admin-1',
      [UserRole.ADMIN],
      'rma-1',
      'Buyer provided more proof',
    );
    expect(reopened.data.status).toBe(RmaStatus.DISPUTED);

    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.CLOSED,
      inspectionNote: null,
    });
    await expect(
      service.reopenDispute('admin-1', [UserRole.ADMIN], 'rma-1', 'nope'),
    ).rejects.toBeInstanceOf(RmaNotPendingException);
  });

  it('approves legacy PENDING as open request', async () => {
    access.assertResourceAccess.mockResolvedValue(undefined);
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.PENDING,
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest
            .fn()
            .mockResolvedValueOnce({ ...baseRma, status: RmaStatus.PENDING })
            .mockResolvedValueOnce({ ...deliveredOrder }),
        };
        return fn(manager);
      },
    );

    const result = await service.approve(
      'seller-1',
      [UserRole.SELLER],
      'rma-1',
    );
    expect(result.data.status).toBe(RmaStatus.APPROVED);
  });

  it('rejects invalid transitions and missing tracking', async () => {
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.REQUESTED,
    });
    await expect(
      service.markReturnShipped('buyer-1', [UserRole.BUYER], 'rma-1', {
        trackingCode: 'AB',
      }),
    ).rejects.toBeInstanceOf(RmaNotPendingException);

    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.REQUESTED,
    });
    await expect(
      service.markReturnShipped('buyer-1', [UserRole.BUYER], 'rma-1', {
        trackingCode: 'TRACK-OK',
      }),
    ).rejects.toBeInstanceOf(RmaNotPendingException);

    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.APPROVED,
    });
    await expect(
      service.markReturnShipped('other-buyer', [UserRole.BUYER], 'rma-1', {
        trackingCode: 'TRACK-OK',
      }),
    ).rejects.toBeInstanceOf(ForbiddenActionException);

    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.RETURN_RECEIVED,
    });
    await expect(
      service.openDispute('buyer-1', [UserRole.BUYER], 'rma-1', 'too early'),
    ).rejects.toBeInstanceOf(RmaNotPendingException);

    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.REFUND_PENDING,
    });
    await expect(
      service.confirmCompleted('buyer-1', [UserRole.BUYER], 'rma-1'),
    ).rejects.toBeInstanceOf(RmaNotPendingException);
  });

  it('rejectReturn requires reason; dispute → GOODS_RETURN_PENDING uphold', async () => {
    access.assertResourceAccess.mockResolvedValue(undefined);
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.RETURN_RECEIVED,
    });
    await expect(
      service.rejectReturn('seller-1', [UserRole.SELLER], 'rma-1', 'no'),
    ).rejects.toBeInstanceOf(RmaNotPendingException);

    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.DISPUTED,
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...baseRma,
            status: RmaStatus.DISPUTED,
          }),
        };
        return fn(manager);
      },
    );

    const upheld = await service.resolveDispute(
      'cs-1',
      [UserRole.CS],
      'rma-1',
      'GOODS_RETURN_PENDING',
      'Uphold seller',
    );
    expect(upheld.data.status).toBe(RmaStatus.GOODS_RETURN_PENDING);
  });

  it('resolveDispute accepts legacy CLOSED as GOODS_RETURN_PENDING alias', async () => {
    access.requireReviewScope.mockReturnValue(undefined);
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.DISPUTED,
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...baseRma,
            status: RmaStatus.DISPUTED,
          }),
        };
        return fn(manager);
      },
    );
    const upheld = await service.resolveDispute(
      'cs-1',
      [UserRole.CS],
      'rma-1',
      'CLOSED',
      'Legacy alias',
    );
    expect(upheld.data.status).toBe(RmaStatus.GOODS_RETURN_PENDING);
  });

  it('goods return: seller ship → buyer confirm closes + restores DELIVERED', async () => {
    access.assertResourceAccess.mockResolvedValue(undefined);
    access.requirePermission.mockReturnValue(undefined);
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.GOODS_RETURN_PENDING,
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...baseRma,
            status: RmaStatus.GOODS_RETURN_PENDING,
          }),
        };
        return fn(manager);
      },
    );
    const shipped = await service.shipGoodsToBuyer(
      'seller-1',
      [UserRole.SELLER],
      'rma-1',
      { trackingCode: 'BACK-123' },
    );
    expect(shipped.data.status).toBe(RmaStatus.GOODS_RETURN_SHIPPED);

    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.GOODS_RETURN_SHIPPED,
      goodsReturnTrackingCode: 'BACK-123',
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest
            .fn()
            .mockResolvedValueOnce({
              ...baseRma,
              status: RmaStatus.GOODS_RETURN_SHIPPED,
              goodsReturnTrackingCode: 'BACK-123',
            })
            .mockResolvedValueOnce({
              id: 'order-1',
              code: 'ORD-1',
              status: OrderStatus.REFUND_APPROVED,
              buyerId: 'buyer-1',
              shopId: 'shop-1',
            }),
        };
        return fn(manager);
      },
    );
    const done = await service.confirmGoodsReceived(
      'buyer-1',
      [UserRole.BUYER],
      'rma-1',
    );
    expect(done.data.status).toBe(RmaStatus.CLOSED);
    expect(orderRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ status: OrderStatus.DELIVERED }),
      expect.anything(),
    );
  });

  it('buyer report goods-return issue escalates; seller can update tracking', async () => {
    access.requirePermission.mockReturnValue(undefined);
    access.assertResourceAccess.mockResolvedValue(undefined);
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.GOODS_RETURN_SHIPPED,
      goodsReturnTrackingCode: 'BAD-1',
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...baseRma,
            status: RmaStatus.GOODS_RETURN_SHIPPED,
            goodsReturnTrackingCode: 'BAD-1',
            escalatedAt: null,
          }),
        };
        return fn(manager);
      },
    );
    const reported = await service.reportGoodsReturnIssue(
      'buyer-1',
      [UserRole.BUYER],
      'rma-1',
      'Wrong tracking / not received',
    );
    expect(reported.data.goodsReturnIssueNote).toContain('Wrong tracking');
    expect(reported.data.escalatedAt).toBeTruthy();

    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.GOODS_RETURN_SHIPPED,
      goodsReturnTrackingCode: 'BAD-1',
      goodsReturnIssueNote: 'Wrong tracking',
      escalatedAt: new Date(),
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...baseRma,
            status: RmaStatus.GOODS_RETURN_SHIPPED,
            goodsReturnTrackingCode: 'BAD-1',
            escalatedAt: new Date(),
          }),
        };
        return fn(manager);
      },
    );
    const updated = await service.updateGoodsReturnTracking(
      'seller-1',
      [UserRole.SELLER],
      'rma-1',
      { trackingCode: 'FIXED-999', carrier: 'VNPost' },
    );
    expect(updated.data.goodsReturnTrackingCode).toBe('FIXED-999');
    expect(updated.data.escalatedAt).toBeTruthy();
  });

  it('reportGoodsReturnIssue is idempotent — no re-notify on same/updated note', async () => {
    access.requirePermission.mockReturnValue(undefined);
    const issueAt = new Date('2026-08-01T00:00:00Z');
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.GOODS_RETURN_SHIPPED,
      goodsReturnIssueNote: 'Wrong tracking',
      goodsReturnIssueAt: issueAt,
      escalatedAt: issueAt,
    });
    const same = await service.reportGoodsReturnIssue(
      'buyer-1',
      [UserRole.BUYER],
      'rma-1',
      'Wrong tracking',
    );
    expect(same.data.goodsReturnIssueNote).toBe('Wrong tracking');
    expect(orderNotify.dispatch).not.toHaveBeenCalled();

    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...baseRma,
            status: RmaStatus.GOODS_RETURN_SHIPPED,
            goodsReturnIssueNote: 'Wrong tracking',
            goodsReturnIssueAt: issueAt,
            escalatedAt: issueAt,
          }),
        };
        return fn(manager);
      },
    );
    orderNotify.dispatch.mockClear();
    const updated = await service.reportGoodsReturnIssue(
      'buyer-1',
      [UserRole.BUYER],
      'rma-1',
      'Still not received — different note',
    );
    expect(updated.data.goodsReturnIssueNote).toContain('Still not received');
    expect(orderNotify.dispatch).not.toHaveBeenCalled();
  });

  it('forceComplete rejects goods-return path; reopen blocked after goods returned', async () => {
    access.requireReviewScope.mockReturnValue(undefined);
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.GOODS_RETURN_SHIPPED,
      escalatedAt: new Date(),
    });
    await expect(
      service.forceComplete('admin-1', [UserRole.ADMIN], 'rma-1', 'oops'),
    ).rejects.toBeInstanceOf(RmaNotPendingException);

    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.CLOSED,
      inspectionNote: 'Damaged by buyer',
      goodsReturnConfirmedAt: new Date(),
    });
    await expect(
      service.reopenDispute(
        'admin-1',
        [UserRole.ADMIN],
        'rma-1',
        'Should not reopen after goods returned',
      ),
    ).rejects.toBeInstanceOf(RmaNotPendingException);
  });

  it('seller markRefundSent requires refund proof; succeeds with proof', async () => {
    access.assertResourceAccess.mockResolvedValue(undefined);
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.REFUND_PENDING,
      refundProofUrl: null,
    });
    await expect(
      service.markRefundSent('seller-1', [UserRole.SELLER], 'rma-1'),
    ).rejects.toBeInstanceOf(RmaNotPendingException);

    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.REFUND_PENDING,
      refundProofUrl: 'https://cdn.example.com/refund.webp',
      escalatedAt: new Date(),
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...baseRma,
            status: RmaStatus.REFUND_PENDING,
            refundProofUrl: 'https://cdn.example.com/refund.webp',
            escalatedAt: new Date(),
          }),
        };
        return fn(manager);
      },
    );

    const result = await service.markRefundSent(
      'seller-1',
      [UserRole.SELLER],
      'rma-1',
    );
    expect(result.data.status).toBe(RmaStatus.REFUND_SENT);
    expect(result.data.escalatedAt).toBeNull();
  });

  it('force receive works after escalate; force complete needs escalate from REFUND_PENDING', async () => {
    access.assertResourceAccess.mockResolvedValue(undefined);
    access.requireReviewScope.mockReturnValue(undefined);

    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.RETURN_SHIPPED,
      escalatedAt: new Date(),
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...baseRma,
            status: RmaStatus.RETURN_SHIPPED,
            escalatedAt: new Date(),
          }),
        };
        return fn(manager);
      },
    );

    const received = await service.markReturnReceived(
      'admin-1',
      [UserRole.ADMIN],
      'rma-1',
      'force',
      { force: true },
    );
    expect(received.data.status).toBe(RmaStatus.RETURN_RECEIVED);

    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.REFUND_PENDING,
      escalatedAt: null,
    });
    await expect(
      service.forceComplete('admin-1', [UserRole.ADMIN], 'rma-1', 'note'),
    ).rejects.toBeInstanceOf(RmaEscalationRequiredException);

    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.REFUND_SENT,
      escalatedAt: null,
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest
            .fn()
            .mockResolvedValueOnce({
              ...baseRma,
              status: RmaStatus.REFUND_SENT,
            })
            .mockResolvedValueOnce({
              ...deliveredOrder,
              status: OrderStatus.REFUND_APPROVED,
            }),
        };
        return fn(manager);
      },
    );

    const forced = await service.forceComplete(
      'admin-1',
      [UserRole.ADMIN],
      'rma-1',
      'Buyer silent',
    );
    expect(forced.data.status).toBe(RmaStatus.COMPLETED);
    expect(events.emit).toHaveBeenCalledWith(
      ORDER_REFUNDED_EVENT,
      expect.objectContaining({ orderId: 'order-1' }),
    );
  });

  it('forceCloseAbandoned requires APPROVED + escalated; restores order DELIVERED', async () => {
    access.requireReviewScope.mockReturnValue(undefined);
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.APPROVED,
      escalatedAt: null,
    });
    await expect(
      service.forceCloseAbandoned('admin-1', [UserRole.ADMIN], 'rma-1'),
    ).rejects.toBeInstanceOf(RmaEscalationRequiredException);

    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.APPROVED,
      escalatedAt: new Date(),
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest
            .fn()
            .mockResolvedValueOnce({
              ...baseRma,
              status: RmaStatus.APPROVED,
              escalatedAt: new Date(),
            })
            .mockResolvedValueOnce({
              ...deliveredOrder,
              status: OrderStatus.REFUND_APPROVED,
            }),
        };
        return fn(manager);
      },
    );

    const closed = await service.forceCloseAbandoned(
      'admin-1',
      [UserRole.CS],
      'rma-1',
      'Buyer never shipped',
    );
    expect(closed.data.status).toBe(RmaStatus.CLOSED);
    expect(orderRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ status: OrderStatus.DELIVERED }),
      expect.anything(),
    );
  });

  it('autoCloseReturnRejected → GOODS_RETURN_PENDING; no-op if status changed', async () => {
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...baseRma,
            status: RmaStatus.RETURN_REJECTED,
            escalatedAt: new Date(),
          }),
        };
        return fn(manager);
      },
    );
    const pending = await service.autoCloseReturnRejected('rma-1');
    expect(pending.status).toBe(RmaStatus.GOODS_RETURN_PENDING);

    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...baseRma,
            status: RmaStatus.DISPUTED,
          }),
        };
        return fn(manager);
      },
    );
    const unchanged = await service.autoCloseReturnRejected('rma-1');
    expect(unchanged.status).toBe(RmaStatus.DISPUTED);
  });

  it('escalateStale is idempotent (no second notify)', async () => {
    const already = {
      ...baseRma,
      escalatedAt: new Date('2026-01-01'),
    };
    const saved = await service.escalateStale(already, 'again');
    expect(saved.escalatedAt).toEqual(already.escalatedAt);
    expect(rmaRepo.save).not.toHaveBeenCalled();
    expect(orderNotify.dispatch).not.toHaveBeenCalled();
  });

  it('full happy path: approve → ship → receive → accept → refund sent → complete', async () => {
    access.assertResourceAccess.mockResolvedValue(undefined);

    // approve
    rmaRepo.findById.mockResolvedValue({ ...baseRma });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest
            .fn()
            .mockResolvedValueOnce({ ...baseRma })
            .mockResolvedValueOnce({ ...deliveredOrder }),
        };
        return fn(manager);
      },
    );
    await service.approve('seller-1', [UserRole.SELLER], 'rma-1');

    // ship
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.APPROVED,
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...baseRma,
            status: RmaStatus.APPROVED,
          }),
        };
        return fn(manager);
      },
    );
    await service.markReturnShipped('buyer-1', [UserRole.BUYER], 'rma-1', {
      trackingCode: 'VN123456',
    });

    // receive
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.RETURN_SHIPPED,
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...baseRma,
            status: RmaStatus.RETURN_SHIPPED,
          }),
        };
        return fn(manager);
      },
    );
    await service.markReturnReceived('seller-1', [UserRole.SELLER], 'rma-1');

    // accept
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.RETURN_RECEIVED,
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...baseRma,
            status: RmaStatus.RETURN_RECEIVED,
          }),
        };
        return fn(manager);
      },
    );
    await service.acceptReturn('seller-1', [UserRole.SELLER], 'rma-1');

    // refund sent
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.REFUND_PENDING,
      refundProofUrl: 'https://cdn.example.com/refund.webp',
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({
            ...baseRma,
            status: RmaStatus.REFUND_PENDING,
            refundProofUrl: 'https://cdn.example.com/refund.webp',
          }),
        };
        return fn(manager);
      },
    );
    await service.markRefundSent('seller-1', [UserRole.SELLER], 'rma-1');

    // complete
    rmaRepo.findById.mockResolvedValue({
      ...baseRma,
      status: RmaStatus.REFUND_SENT,
    });
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest
            .fn()
            .mockResolvedValueOnce({
              ...baseRma,
              status: RmaStatus.REFUND_SENT,
            })
            .mockResolvedValueOnce({
              ...deliveredOrder,
              status: OrderStatus.REFUND_APPROVED,
            }),
        };
        return fn(manager);
      },
    );
    const done = await service.confirmCompleted(
      'buyer-1',
      [UserRole.BUYER],
      'rma-1',
    );
    expect(done.data.status).toBe(RmaStatus.COMPLETED);
    expect(events.emit).toHaveBeenCalledWith(
      ORDER_REFUNDED_EVENT,
      expect.objectContaining({ orderId: 'order-1' }),
    );
  });
});
