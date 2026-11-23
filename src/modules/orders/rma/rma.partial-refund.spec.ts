import { ORDER_REFUNDED_EVENT } from '../../../common/constants/order-events';
import { refundCaseRecorderStub } from '../../../common/testing/refund-case-recorder.stub';
import { OrderStatus } from '../../../common/constants/order-status';
import { RmaStatus } from '../../../common/constants/rma-status';
import { UserRole } from '../../../common/constants/user-role';
import { RmaRefundAmountInvalidException } from '../../../common/errors/domain.exceptions';
import { RmaService } from './rma.service';

/** R3: partial refund must not mark the order REFUNDED, must not reverse commissions. */
describe('RmaService partial refund (R3)', () => {
  const dataSource = { transaction: jest.fn() };
  const rmaRepo = {
    findById: jest.fn(),
    save: jest.fn(async (r: unknown) => r),
    sumCompletedRefundCents: jest.fn(),
  };
  const orderRepo = { findById: jest.fn(), save: jest.fn(async (o: unknown) => o) };
  const historyRepo = { insert: jest.fn() };
  const orderNotify = { toUser: jest.fn(), dispatch: jest.fn() };
  const access = {
    requirePermission: jest.fn(),
    requireReviewScope: jest.fn(),
    assertResourceAccess: jest.fn(),
    assertStaffShopConfinement: jest.fn().mockResolvedValue(undefined),
    resolveStaffListShopId: jest.fn().mockResolvedValue(null),
  };
  const audit = { info: jest.fn(), error: jest.fn() };
  const events = { emit: jest.fn() };
  const salesEligibility = {
    markEligibleIfReady: jest.fn(),
    clearOnRefund: jest.fn(),
  };
  const noop = {} as never;
  const service = new RmaService(
    dataSource as never,
    rmaRepo as never,
    orderRepo as never,
    historyRepo as never,
    noop,
    noop,
    noop,
    orderNotify as never,
    access as never,
    audit as never,
    noop,
    events as never,
    salesEligibility as never,
    refundCaseRecorderStub() as never,
  );

  const ELIGIBLE = new Date('2026-11-01T00:00:00Z');
  const rmaBase = {
    id: 'rma-1',
    orderId: 'order-1',
    buyerId: 'buyer-1',
    shopId: 'shop-1',
    status: RmaStatus.REQUESTED,
    bankInfo: { bankName: 'VCB', accountNumber: '1234567890', accountName: 'A' },
    refundAmount: null as string | null,
    refundCurrency: null as string | null,
    escalatedAt: null,
    refundProofUrl: null,
  };
  const orderBase = {
    id: 'order-1',
    code: 'ORD-1',
    buyerId: 'buyer-1',
    shopId: 'shop-1',
    status: OrderStatus.DELIVERED,
    total: '1000.00',
    currency: 'TWD',
    salesEligibleAt: ELIGIBLE,
  };

  function withManagerRows(rma: object, order: object) {
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) =>
        fn({ findOne: jest.fn().mockResolvedValueOnce({ ...rma }).mockResolvedValueOnce({ ...order }) }),
    );
  }

  beforeEach(() => {
    for (const m of [
      dataSource.transaction,
      rmaRepo.findById,
      rmaRepo.sumCompletedRefundCents,
      orderRepo.findById,
      orderRepo.save,
      rmaRepo.save,
      historyRepo.insert,
      orderNotify.toUser,
      orderNotify.dispatch,
      access.assertResourceAccess,
      audit.info,
      events.emit,
      salesEligibility.markEligibleIfReady,
      salesEligibility.clearOnRefund,
    ]) {
      m.mockReset();
    }
    rmaRepo.save.mockImplementation(async (r: unknown) => r);
    orderRepo.save.mockImplementation(async (o: unknown) => o);
    rmaRepo.sumCompletedRefundCents.mockResolvedValue(0);
    access.assertResourceAccess.mockResolvedValue(undefined);
    salesEligibility.markEligibleIfReady.mockResolvedValue(false);
    salesEligibility.clearOnRefund.mockResolvedValue(undefined);
  });

  describe('approve', () => {
    beforeEach(() => rmaRepo.findById.mockResolvedValue({ ...rmaBase }));

    it('stores a partial amount (2 decimals) and flags it partial in the audit row', async () => {
      withManagerRows(rmaBase, orderBase);
      const r = await service.approve('s', [UserRole.ADMIN], 'rma-1', 'ok', '250.5');
      expect(r.data.refundAmount).toBe('250.50');
      expect(r.data.refundCurrency).toBe('TWD');
      expect(orderRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: OrderStatus.REFUND_APPROVED }),
        expect.anything(),
      );
      expect(audit.info).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'rma.approve',
          meta: expect.objectContaining({ partial: true, refundAmount: '250.50' }),
        }),
      );
    });

    // C1-3 (client E4), narrowed by review: the amount decides third-party commission clawback, so it is
    // gated in the SERVICE (both approve routes): ADMIN / SUPER_ADMIN, or the seller of the shop.
    it.each([[[UserRole.SELLER]], [[UserRole.ADMIN]], [[UserRole.SUPER_ADMIN]]])(
      'roles %j may set a partial refundAmount',
      async (roles) => {
        withManagerRows(rmaBase, orderBase);
        const r = await service.approve('s', roles, 'rma-1', undefined, '250.00');
        expect(r.data.refundAmount).toBe('250.00');
        expect(audit.info).toHaveBeenCalledWith(
          expect.objectContaining({ meta: expect.objectContaining({ partial: true }) }),
        );
      },
    );

    it.each([
      [[UserRole.CS]],
      [[UserRole.WAREHOUSE]],
      [[UserRole.ACCOUNTANT]],
      [[UserRole.SELLER, UserRole.CS]],
      [[UserRole.SELLER, UserRole.WAREHOUSE]],
      [[UserRole.BUYER]],
    ])('roles %j cannot set refundAmount (RMA_REFUND_AMOUNT_INVALID), nothing is written', async (roles) => {
      withManagerRows(rmaBase, orderBase);
      await expect(service.approve('s', roles, 'rma-1', undefined, '250.00')).rejects.toMatchObject({
        response: { error: { code: 'RMA_REFUND_AMOUNT_INVALID' } },
      });
      expect(orderRepo.save).not.toHaveBeenCalled();
      expect(rmaRepo.save).not.toHaveBeenCalled();
    });

    it('CS / WAREHOUSE may still approve the full remaining amount (no refundAmount)', async () => {
      for (const role of [UserRole.CS, UserRole.WAREHOUSE]) {
        withManagerRows(rmaBase, orderBase);
        const r = await service.approve('s', [role], 'rma-1');
        expect(r.data.refundAmount).toBe('1000.00');
      }
    });

    it('a seller is still bound by the remaining amount and by shop access', async () => {
      withManagerRows(rmaBase, orderBase);
      await expect(service.approve('s', [UserRole.SELLER], 'rma-1', undefined, '1000.01')).rejects.toBeInstanceOf(
        RmaRefundAmountInvalidException,
      );
      expect(orderRepo.save).not.toHaveBeenCalled();
      withManagerRows(rmaBase, orderBase);
      access.assertResourceAccess.mockRejectedValueOnce(new Error('not your shop'));
      await expect(service.approve('other', [UserRole.SELLER], 'rma-1', undefined, '10.00')).rejects.toBeDefined();
      expect(rmaRepo.save).not.toHaveBeenCalled();
    });

    it('a seller approving without refundAmount still gets the full-refund approve', async () => {
      withManagerRows(rmaBase, orderBase);
      const r = await service.approve('s', [UserRole.SELLER], 'rma-1');
      expect(r.data.refundAmount).toBe('1000.00');
    });

    it('default is the whole total, kept verbatim, and not partial', async () => {
      withManagerRows(rmaBase, orderBase);
      const r = await service.approve('s', [UserRole.SELLER], 'rma-1');
      expect(r.data.refundAmount).toBe('1000.00');
      expect(audit.info).toHaveBeenCalledWith(
        expect.objectContaining({ meta: expect.objectContaining({ partial: false }) }),
      );
    });

    it.each(['1000.01', '0', '0.00', '99999'])('rejects %s (above the total or not positive)', async (amt) => {
      withManagerRows(rmaBase, orderBase);
      await expect(service.approve('s', [UserRole.ADMIN], 'rma-1', undefined, amt)).rejects.toBeInstanceOf(
        RmaRefundAmountInvalidException,
      );
      expect(orderRepo.save).not.toHaveBeenCalled();
      expect(rmaRepo.save).not.toHaveBeenCalled();
    });

    it('the amount already refunded by an earlier completed RMA counts against the total', async () => {
      rmaRepo.sumCompletedRefundCents.mockResolvedValue(40000);
      withManagerRows(rmaBase, orderBase);
      const def = await service.approve('s', [UserRole.SELLER], 'rma-1');
      expect(def.data.refundAmount).toBe('600.00');
      withManagerRows(rmaBase, orderBase);
      await expect(
        service.approve('s', [UserRole.SUPER_ADMIN], 'rma-1', undefined, '600.01'),
      ).rejects.toBeInstanceOf(RmaRefundAmountInvalidException);
    });
  });

  describe('completion', () => {
    const sent = { ...rmaBase, status: RmaStatus.REFUND_SENT, refundAmount: '250.00', refundCurrency: 'TWD' };
    const approvedOrder = { ...orderBase, status: OrderStatus.REFUND_APPROVED };

    it('partial: order goes back to DELIVERED, no REFUNDED, proportional reversal event (C1-1), eligibility untouched', async () => {
      rmaRepo.findById.mockResolvedValue({ ...sent });
      withManagerRows(sent, approvedOrder);
      const r = await service.confirmCompleted('buyer-1', [UserRole.BUYER], 'rma-1');
      expect(r.data.status).toBe(RmaStatus.COMPLETED);
      expect(r.data.orderStatus).toBe(OrderStatus.DELIVERED);
      expect(orderRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: OrderStatus.DELIVERED }),
        expect.anything(),
      );
      expect(historyRepo.insert).toHaveBeenCalledWith(
        expect.objectContaining({ fromStatus: OrderStatus.REFUND_APPROVED, toStatus: OrderStatus.DELIVERED }),
        expect.anything(),
      );
      // C1-1 (deliberately inverted from Phase A, which emitted nothing on a partial):
      // the event now fires for a partial too so commissions are reduced in proportion.
      expect(events.emit).toHaveBeenCalledWith(
        ORDER_REFUNDED_EVENT,
        expect.objectContaining({ orderId: 'order-1', rmaId: 'rma-1' }),
      );
      expect(salesEligibility.clearOnRefund).not.toHaveBeenCalled();
      // sales_eligible_at is never touched on the partial path: the order object keeps its value
      // and no eligibility call (which could backdate it) is made
      expect(salesEligibility.markEligibleIfReady).not.toHaveBeenCalled();
      const saved = orderRepo.save.mock.calls.map((c) => c[0] as { salesEligibleAt?: Date | null });
      expect(saved.every((o) => o.salesEligibleAt === ELIGIBLE)).toBe(true);
    });

    it('C1-4: the completion text names the refund in the display currency of the order (locked rate)', async () => {
      const usdOrder = { ...approvedOrder, displayCurrency: 'USD', displayTotal: '31.00', fxRate: '0.03100000' };
      // a buyer confirming their own refund gets no echo, so use the admin force path
      const pending = { ...sent, status: RmaStatus.REFUND_PENDING, escalatedAt: new Date() as never };
      rmaRepo.findById.mockResolvedValue({ ...pending });
      withManagerRows(pending, { ...usdOrder, status: OrderStatus.DELIVERED });
      await service.forceComplete('admin', [UserRole.ADMIN], 'rma-1', 'stuck');
      expect(orderNotify.toUser).toHaveBeenCalledWith(
        'buyer-1',
        'Refund completed',
        'Order ORD-1 partial refund of 7.75 USD is complete.',
        expect.anything(),
        expect.anything(),
      );
    });

    it('C1-1: the refund event fires only AFTER the transaction committed (the reversal reads committed amounts)', async () => {
      rmaRepo.findById.mockResolvedValue({ ...sent });
      const log: string[] = [];
      dataSource.transaction.mockImplementation(
        async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
          const out = await fn({
            findOne: jest.fn().mockResolvedValueOnce({ ...sent }).mockResolvedValueOnce({ ...approvedOrder }),
          });
          log.push('commit');
          return out;
        },
      );
      events.emit.mockImplementation(() => log.push('emit'));
      await service.confirmCompleted('buyer-1', [UserRole.BUYER], 'rma-1');
      expect(log).toEqual(['commit', 'emit']);
    });

    it('full amount equal to the total keeps the old behaviour (REFUNDED, clear, event)', async () => {
      const full = { ...sent, refundAmount: '1000.00' };
      rmaRepo.findById.mockResolvedValue({ ...full });
      withManagerRows(full, approvedOrder);
      const r = await service.confirmCompleted('buyer-1', [UserRole.BUYER], 'rma-1');
      expect(r.data.orderStatus).toBe(OrderStatus.REFUNDED);
      expect(salesEligibility.clearOnRefund).toHaveBeenCalledWith('order-1', expect.anything());
      expect(events.emit).toHaveBeenCalledWith(ORDER_REFUNDED_EVENT, expect.objectContaining({ orderId: 'order-1' }));
      expect(salesEligibility.markEligibleIfReady).not.toHaveBeenCalled();
    });

    it('a second partial that brings the running total to the order total is a full refund', async () => {
      rmaRepo.sumCompletedRefundCents.mockResolvedValue(75000);
      rmaRepo.findById.mockResolvedValue({ ...sent });
      withManagerRows(sent, approvedOrder);
      const r = await service.confirmCompleted('buyer-1', [UserRole.BUYER], 'rma-1');
      expect(r.data.orderStatus).toBe(OrderStatus.REFUNDED);
      expect(events.emit).toHaveBeenCalledWith(ORDER_REFUNDED_EVENT, expect.anything());
    });

    it('a second partial below the running total stays partial', async () => {
      rmaRepo.sumCompletedRefundCents.mockResolvedValue(74999);
      rmaRepo.findById.mockResolvedValue({ ...sent });
      withManagerRows(sent, approvedOrder);
      const r = await service.confirmCompleted('buyer-1', [UserRole.BUYER], 'rma-1');
      expect(r.data.orderStatus).toBe(OrderStatus.DELIVERED);
      // C1-1: partial completions also fire the event (proportional reversal)
      expect(events.emit).toHaveBeenCalledTimes(1);
    });

    it('legacy row without a stored amount is still a full refund', async () => {
      const legacy = { ...sent, refundAmount: null };
      rmaRepo.findById.mockResolvedValue({ ...legacy });
      withManagerRows(legacy, approvedOrder);
      const r = await service.confirmCompleted('buyer-1', [UserRole.BUYER], 'rma-1');
      expect(r.data.orderStatus).toBe(OrderStatus.REFUNDED);
      expect(r.data.refundAmount).toBe('1000.00');
    });

    it('forceComplete of a partial RMA from a DELIVERED order leaves it DELIVERED (event fires for the proportional reversal, C1-1)', async () => {
      const pending = { ...sent, status: RmaStatus.REFUND_PENDING, escalatedAt: new Date() as never };
      rmaRepo.findById.mockResolvedValue({ ...pending });
      withManagerRows(pending, { ...orderBase });
      const r = await service.forceComplete('admin', [UserRole.ADMIN], 'rma-1', 'stuck');
      expect(r.data.orderStatus).toBe(OrderStatus.DELIVERED);
      expect(events.emit).toHaveBeenCalledTimes(1);
      expect(salesEligibility.clearOnRefund).not.toHaveBeenCalled();
    });

    it('forceComplete of a FULL RMA from a DELIVERED order still ends REFUNDED', async () => {
      const pending = { ...sent, status: RmaStatus.REFUND_PENDING, refundAmount: '1000.00', escalatedAt: new Date() as never };
      rmaRepo.findById.mockResolvedValue({ ...pending });
      withManagerRows(pending, { ...orderBase });
      const r = await service.forceComplete('admin', [UserRole.ADMIN], 'rma-1', 'stuck');
      expect(r.data.orderStatus).toBe(OrderStatus.REFUNDED);
      expect(events.emit).toHaveBeenCalledWith(ORDER_REFUNDED_EVENT, expect.anything());
    });
  });
});
