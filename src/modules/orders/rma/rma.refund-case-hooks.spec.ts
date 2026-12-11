import { OrderStatus } from '../../../common/constants/order-status';
import { RmaStatus } from '../../../common/constants/rma-status';
import { UserRole } from '../../../common/constants/user-role';
import { refundCaseRecorderStub } from '../../../common/testing/refund-case-recorder.stub';
import { Order } from '../entities/order.entity';
import { RmaRequest } from '../entities/rma-request.entity';
import { RmaService } from './rma.service';

/**
 * C2-1: the seam of the main design decision. Every RMA step that opens or mirrors a refund case must
 * call the recorder INSIDE the RMA transaction (with its manager, the saved RMA and the right actor) and
 * publish AFTER the commit with exactly what the recorder returned. Deleting a call site must fail here.
 */
describe('RmaService -> refund case hooks', () => {
  const trail: string[] = [];
  const recorder = refundCaseRecorderStub();
  const CHANGE = [{ caseId: 'case-1' }];
  let manager: { findOne: jest.Mock };
  let rmaRow: Record<string, unknown>;

  const dataSource = {
    transaction: jest.fn(async (fn: (m: unknown) => Promise<unknown>) => {
      const out = await fn(manager);
      trail.push('tx-end');
      return out;
    }),
  };
  const rmaRepo = {
    findById: jest.fn(),
    sumCompletedRefundCents: jest.fn().mockResolvedValue(0),
    save: jest.fn(async (r: unknown) => r),
  };
  const orderRepo = {
    findById: jest.fn(),
    findByIds: jest.fn().mockResolvedValue([]),
    save: jest.fn(async (o: unknown) => o),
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
  };
  const service = new RmaService(
    dataSource as never,
    rmaRepo as never,
    orderRepo as never,
    { insert: jest.fn() } as never,
    {} as never,
    {} as never,
    {
      findActiveByShopAndRole: jest.fn().mockResolvedValue([]),
      findActiveByRole: jest.fn().mockResolvedValue([]),
      findByIds: jest.fn().mockResolvedValue([]),
    } as never,
    orderNotify as never,
    access as never,
    { info: jest.fn(), error: jest.fn() } as never,
    { findByIds: jest.fn().mockResolvedValue([]) } as never,
    { emit: jest.fn() } as never,
    {
      markEligibleIfReady: jest.fn(),
      clearOnRefund: jest.fn().mockResolvedValue(undefined),
    } as never,
    recorder as never,
  );

  const order = (status: OrderStatus) => ({
    id: 'order-1',
    code: 'ORD-1',
    buyerId: 'buyer-1',
    shopId: 'shop-1',
    status,
    total: '100.00',
    currency: 'TWD',
    paymentMethod: 'OFF_PLATFORM',
  });
  const rma = (status: RmaStatus, over: Record<string, unknown> = {}) => ({
    id: 'rma-1',
    orderId: 'order-1',
    buyerId: 'buyer-1',
    shopId: 'shop-1',
    status,
    reason: 'r',
    evidenceUrls: [],
    bankInfo: { bankName: 'b', accountNumber: '1', accountName: 'a' },
    refundAmount: '100.00',
    refundCurrency: 'TWD',
    refundProofUrl: 'proof.png',
    statusChangedAt: new Date(),
    escalatedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  });
  const arrange = (
    status: RmaStatus,
    orderStatus = OrderStatus.DELIVERED,
    over: Record<string, unknown> = {},
  ) => {
    rmaRow = rma(status, over);
    rmaRepo.findById.mockResolvedValue({ ...rmaRow });
    manager = {
      findOne: jest.fn(async (entity: unknown) =>
        entity === RmaRequest
          ? { ...rmaRow }
          : entity === Order
            ? order(orderStatus)
            : null,
      ),
    };
  };

  beforeEach(() => {
    jest.clearAllMocks();
    trail.length = 0;
    access.assertResourceAccess.mockResolvedValue(undefined);
    rmaRepo.sumCompletedRefundCents.mockResolvedValue(0);
    for (const m of [
      'ensureForRma',
      'ensureForCancel',
      'syncRmaSent',
      'syncRmaCompleted',
    ] as const) {
      recorder[m].mockImplementation(async () => {
        trail.push(m);
        return CHANGE;
      });
    }
    recorder.publish.mockImplementation(async () => {
      trail.push('publish');
    });
    recorder.isShopOwner.mockResolvedValue(true);
  });

  it('acceptReturn opens the case inside the transaction (manager, saved RMA at REFUND_PENDING, order, actor) and publishes after the commit', async () => {
    arrange(RmaStatus.RETURN_RECEIVED);
    await service.acceptReturn('seller-1', [UserRole.SELLER], 'rma-1');
    expect(recorder.ensureForRma).toHaveBeenCalledTimes(1);
    expect(recorder.ensureForRma).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({
        id: 'rma-1',
        status: RmaStatus.REFUND_PENDING,
      }),
      expect.objectContaining({ id: 'order-1' }),
      'seller-1',
    );
    expect(recorder.publish).toHaveBeenCalledWith(CHANGE);
    expect(trail).toEqual(['ensureForRma', 'tx-end', 'publish']);
  });

  it('resolveDispute opens the case only for REFUND_PENDING, never for the goods-return decision', async () => {
    arrange(RmaStatus.DISPUTED);
    await service.resolveDispute(
      'admin-1',
      [UserRole.ADMIN],
      'rma-1',
      'REFUND_PENDING',
    );
    expect(recorder.ensureForRma).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({
        id: 'rma-1',
        status: RmaStatus.REFUND_PENDING,
      }),
      expect.objectContaining({ id: 'order-1' }),
      'admin-1',
    );
    expect(trail.slice(0, 3)).toEqual(['ensureForRma', 'tx-end', 'publish']);

    jest.clearAllMocks();
    trail.length = 0;
    arrange(RmaStatus.DISPUTED);
    await service.resolveDispute(
      'admin-1',
      [UserRole.ADMIN],
      'rma-1',
      'GOODS_RETURN_PENDING',
    );
    expect(recorder.ensureForRma).not.toHaveBeenCalled();
  });

  it('markRefundSent mirrors "seller transferred" with the actor, the shop-owner flag and the note, inside the transaction', async () => {
    arrange(RmaStatus.REFUND_PENDING);
    await service.markRefundSent(
      'seller-1',
      [UserRole.SELLER],
      'rma-1',
      ' sent by bank ',
    );
    expect(recorder.isShopOwner).toHaveBeenCalledWith(
      manager,
      'shop-1',
      'seller-1',
    );
    expect(recorder.syncRmaSent).toHaveBeenCalledTimes(1);
    expect(recorder.syncRmaSent).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({ id: 'rma-1', status: RmaStatus.REFUND_SENT }),
      { id: 'seller-1', roles: [UserRole.SELLER], isShopOwner: true },
      'sent by bank',
    );
    expect(recorder.publish).toHaveBeenCalledWith(CHANGE);
    expect(trail).toEqual(['syncRmaSent', 'tx-end', 'publish']);
  });

  it('a forced refund-sent by an admin passes the admin roles and isShopOwner=false', async () => {
    arrange(RmaStatus.REFUND_PENDING, OrderStatus.DELIVERED, {
      escalatedAt: new Date(),
      refundProofUrl: null,
    });
    recorder.isShopOwner.mockResolvedValue(false);
    await service.markRefundSent(
      'admin-1',
      [UserRole.ADMIN],
      'rma-1',
      'seller unreachable',
      { force: true },
    );
    expect(recorder.syncRmaSent).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({ id: 'rma-1' }),
      { id: 'admin-1', roles: [UserRole.ADMIN], isShopOwner: false },
      'seller unreachable',
    );
  });

  it('self dealing: a buyer who owns the shop cannot confirm through the RMA route (409 SELF_DEALING, nothing written); an admin force-complete still works', async () => {
    arrange(RmaStatus.REFUND_SENT, OrderStatus.REFUND_APPROVED);
    recorder.isShopOwner.mockResolvedValue(true);
    await expect(
      service.confirmCompleted('buyer-1', [UserRole.BUYER], 'rma-1'),
    ).rejects.toMatchObject({
      status: 409,
      response: { error: { details: { reason: 'SELF_DEALING' } } },
    });
    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(recorder.syncRmaCompleted).not.toHaveBeenCalled();

    access.requireReviewScope.mockReturnValue(undefined);
    await service.forceComplete(
      'admin-1',
      [UserRole.ADMIN],
      'rma-1',
      'verified with the bank statement',
    );
    expect(recorder.syncRmaCompleted).toHaveBeenCalledTimes(1);
  });

  it('confirmCompleted mirrors "buyer received" into the case in the RMA transaction (saved COMPLETED RMA, order, buyer roles, note)', async () => {
    arrange(RmaStatus.REFUND_SENT, OrderStatus.REFUND_APPROVED);
    recorder.isShopOwner.mockResolvedValue(false);
    await service.confirmCompleted(
      'buyer-1',
      [UserRole.BUYER],
      'rma-1',
      'got it',
    );
    expect(recorder.syncRmaCompleted).toHaveBeenCalledTimes(1);
    expect(recorder.syncRmaCompleted).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({ id: 'rma-1', status: RmaStatus.COMPLETED }),
      expect.objectContaining({ id: 'order-1' }),
      { id: 'buyer-1', roles: [UserRole.BUYER] },
      'got it',
    );
    expect(trail).toEqual(['syncRmaCompleted', 'tx-end', 'publish']);
    expect(recorder.publish).toHaveBeenCalledWith(CHANGE);
  });

  it('forceComplete passes the ADMIN roles and its note to the case mirror', async () => {
    arrange(RmaStatus.REFUND_SENT, OrderStatus.REFUND_APPROVED);
    access.requireReviewScope.mockReturnValue(undefined);
    await service.forceComplete(
      'admin-1',
      [UserRole.SUPER_ADMIN],
      'rma-1',
      'buyer silent',
    );
    expect(recorder.syncRmaCompleted).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({ id: 'rma-1', status: RmaStatus.COMPLETED }),
      expect.anything(),
      { id: 'admin-1', roles: [UserRole.SUPER_ADMIN] },
      'buyer silent',
    );
    expect(trail).toEqual(['syncRmaCompleted', 'tx-end', 'publish']);
  });
});
