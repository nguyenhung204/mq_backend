import { RMA_WINDOW_DAYS } from '../../../common/constants/order.constants';
import { OrderStatus } from '../../../common/constants/order-status';
import { SettlementStatus } from '../../../common/constants/settlement-status';
import { OrderSalesEligibilityService } from './order-sales-eligibility.service';

describe('OrderSalesEligibilityService', () => {
  const dataSource = {
    transaction: jest.fn(),
    getRepository: jest.fn(),
  };
  const orderRepo = {
    findById: jest.fn(),
    save: jest.fn(async (o: unknown) => o),
  };
  const rmaRepo = {
    findActiveByOrderId: jest.fn(),
  };
  const settlementRepo = {
    findByOrderId: jest.fn(),
    insert: jest.fn(),
    updateStatusByIds: jest.fn(),
  };
  const events = { emit: jest.fn() };
  const audit = { info: jest.fn(), error: jest.fn() };

  const service = new OrderSalesEligibilityService(
    dataSource as never,
    orderRepo as never,
    rmaRepo as never,
    settlementRepo as never,
    events as never,
    audit as never,
  );

  const deliveredAt = new Date('2026-07-01T12:00:00.000Z');
  const baseOrder = {
    id: 'order-1',
    buyerId: 'buyer-1',
    shopId: 'shop-1',
    status: OrderStatus.DELIVERED,
    subtotal: '2000.00',
    currency: 'TWD',
    paidAt: new Date('2026-06-28T00:00:00.000Z'),
    deliveredAt,
    salesEligibleAt: null as Date | null,
  };

  const daysAfterDelivered = (days: number, ms = 0): Date => {
    const d = new Date(deliveredAt);
    d.setUTCDate(d.getUTCDate() + days);
    if (ms) d.setTime(d.getTime() + ms);
    return d;
  };

  const mockTxnWithLocked = (locked: typeof baseOrder) => {
    dataSource.transaction.mockImplementation(
      async (fn: (m: { findOne: jest.Mock }) => Promise<unknown>) => {
        const manager = {
          findOne: jest.fn().mockResolvedValue({ ...locked }),
        };
        return fn(manager);
      },
    );
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
    orderRepo.save.mockImplementation(async (o: unknown) => o);
    rmaRepo.findActiveByOrderId.mockResolvedValue(null);
    settlementRepo.findByOrderId.mockResolvedValue(null);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('isEligibleCandidate — revenue gate', () => {
    it('false when paid+delivered but still inside 7-day RMA window (day 0..6)', () => {
      for (const day of [0, 1, 3, 6]) {
        expect(
          service.isEligibleCandidate(
            baseOrder as never,
            false,
            daysAfterDelivered(day),
          ),
        ).toBe(false);
      }
    });

    it('false one ms before window end (paid+delivered+no RMA, not yet day 7)', () => {
      const almost = daysAfterDelivered(RMA_WINDOW_DAYS, -1);
      expect(
        service.isEligibleCandidate(baseOrder as never, false, almost),
      ).toBe(false);
    });

    it('true exactly at deliveredAt + 7 days (boundary inclusive)', () => {
      expect(
        service.isEligibleCandidate(
          baseOrder as never,
          false,
          daysAfterDelivered(RMA_WINDOW_DAYS),
        ),
      ).toBe(true);
    });

    it('false when unpaid (no paidAt) even after window', () => {
      expect(
        service.isEligibleCandidate(
          { ...baseOrder, paidAt: null } as never,
          false,
          daysAfterDelivered(RMA_WINDOW_DAYS + 1),
        ),
      ).toBe(false);
    });

    it('false when not DELIVERED (SHIPPED / CANCELLED / REFUNDED)', () => {
      const after = daysAfterDelivered(RMA_WINDOW_DAYS + 1);
      for (const status of [
        OrderStatus.SHIPPED,
        OrderStatus.CANCELLED,
        OrderStatus.REFUNDED,
        OrderStatus.PAID,
      ]) {
        expect(
          service.isEligibleCandidate(
            { ...baseOrder, status } as never,
            false,
            after,
          ),
        ).toBe(false);
      }
    });

    it('false when missing deliveredAt', () => {
      expect(
        service.isEligibleCandidate(
          { ...baseOrder, deliveredAt: null } as never,
          false,
          daysAfterDelivered(RMA_WINDOW_DAYS + 1),
        ),
      ).toBe(false);
    });

    it('false when active RMA even after window', () => {
      expect(
        service.isEligibleCandidate(
          baseOrder as never,
          true,
          daysAfterDelivered(RMA_WINDOW_DAYS + 1),
        ),
      ).toBe(false);
    });

    it('false when already salesEligibleAt (idempotent gate)', () => {
      expect(
        service.isEligibleCandidate(
          {
            ...baseOrder,
            salesEligibleAt: daysAfterDelivered(RMA_WINDOW_DAYS),
          } as never,
          false,
          daysAfterDelivered(RMA_WINDOW_DAYS + 10),
        ),
      ).toBe(false);
    });
  });

  describe('markEligibleIfReady — no premature revenue', () => {
    it('does not insert settlement or emit when still inside 7-day window', async () => {
      jest.useFakeTimers().setSystemTime(daysAfterDelivered(3));
      orderRepo.findById.mockResolvedValue({ ...baseOrder });

      const ok = await service.markEligibleIfReady('order-1');

      expect(ok).toBe(false);
      expect(dataSource.transaction).not.toHaveBeenCalled();
      expect(settlementRepo.insert).not.toHaveBeenCalled();
      expect(events.emit).not.toHaveBeenCalled();
    });

    it('does not mark when unpaid even after window', async () => {
      jest
        .useFakeTimers()
        .setSystemTime(daysAfterDelivered(RMA_WINDOW_DAYS + 1));
      orderRepo.findById.mockResolvedValue({
        ...baseOrder,
        paidAt: null,
      });

      const ok = await service.markEligibleIfReady('order-1');

      expect(ok).toBe(false);
      expect(settlementRepo.insert).not.toHaveBeenCalled();
      expect(events.emit).not.toHaveBeenCalled();
    });

    it('does not mark when active RMA after window', async () => {
      jest
        .useFakeTimers()
        .setSystemTime(daysAfterDelivered(RMA_WINDOW_DAYS + 1));
      orderRepo.findById.mockResolvedValue({ ...baseOrder });
      rmaRepo.findActiveByOrderId.mockResolvedValue({ id: 'rma-1' });

      const ok = await service.markEligibleIfReady('order-1');

      expect(ok).toBe(false);
      expect(settlementRepo.insert).not.toHaveBeenCalled();
      expect(events.emit).not.toHaveBeenCalled();
    });

    it('does not mark REFUNDED / cancelled-style non-DELIVERED', async () => {
      jest
        .useFakeTimers()
        .setSystemTime(daysAfterDelivered(RMA_WINDOW_DAYS + 1));
      orderRepo.findById.mockResolvedValue({
        ...baseOrder,
        status: OrderStatus.REFUNDED,
      });

      const ok = await service.markEligibleIfReady('order-1');

      expect(ok).toBe(false);
      expect(settlementRepo.insert).not.toHaveBeenCalled();
    });

    it('idempotent: already eligible → false, no second settlement/event', async () => {
      orderRepo.findById.mockResolvedValue({
        ...baseOrder,
        salesEligibleAt: daysAfterDelivered(RMA_WINDOW_DAYS),
      });

      const ok = await service.markEligibleIfReady('order-1');

      expect(ok).toBe(false);
      expect(settlementRepo.insert).not.toHaveBeenCalled();
      expect(events.emit).not.toHaveBeenCalled();
    });

    it('happy path: inserts settlement once and emits sales_eligible + rank', async () => {
      const afterWindow = daysAfterDelivered(RMA_WINDOW_DAYS + 1);
      jest.useFakeTimers().setSystemTime(afterWindow);

      orderRepo.findById.mockResolvedValue({ ...baseOrder });
      mockTxnWithLocked(baseOrder);

      const ok = await service.markEligibleIfReady('order-1');

      expect(ok).toBe(true);
      expect(settlementRepo.insert).toHaveBeenCalledTimes(1);
      expect(settlementRepo.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          orderId: 'order-1',
          shopId: 'shop-1',
          amount: '2000.00',
          currency: 'TWD',
        }),
        expect.anything(),
      );
      expect(events.emit).toHaveBeenCalledWith(
        'order.sales_eligible',
        expect.objectContaining({
          orderId: 'order-1',
          subtotal: '2000.00',
        }),
      );
      expect(events.emit).toHaveBeenCalledWith(
        'order.rank_qualify',
        expect.objectContaining({ orderId: 'order-1' }),
      );
      // Eligible timestamp = deliveredAt + 7d (not "now")
      expect(orderRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          salesEligibleAt: daysAfterDelivered(RMA_WINDOW_DAYS),
        }),
        expect.anything(),
      );
    });

    it('does not double-insert settlement if row already exists', async () => {
      jest
        .useFakeTimers()
        .setSystemTime(daysAfterDelivered(RMA_WINDOW_DAYS + 1));
      orderRepo.findById.mockResolvedValue({ ...baseOrder });
      settlementRepo.findByOrderId.mockResolvedValue({
        id: 'set-existing',
        orderId: 'order-1',
        status: SettlementStatus.PENDING_RECONCILE,
      });
      mockTxnWithLocked(baseOrder);

      const ok = await service.markEligibleIfReady('order-1');

      expect(ok).toBe(true);
      expect(settlementRepo.insert).not.toHaveBeenCalled();
      expect(events.emit).toHaveBeenCalledWith(
        'order.sales_eligible',
        expect.anything(),
      );
    });

    it('aborts in transaction if RMA appears after pre-check (race)', async () => {
      jest
        .useFakeTimers()
        .setSystemTime(daysAfterDelivered(RMA_WINDOW_DAYS + 1));
      orderRepo.findById.mockResolvedValue({ ...baseOrder });
      rmaRepo.findActiveByOrderId
        .mockResolvedValueOnce(null) // pre-check
        .mockResolvedValueOnce({ id: 'rma-race' }); // inside txn
      mockTxnWithLocked(baseOrder);

      const ok = await service.markEligibleIfReady('order-1');

      expect(ok).toBe(false);
      expect(settlementRepo.insert).not.toHaveBeenCalled();
      expect(events.emit).not.toHaveBeenCalled();
    });
  });

  describe('clearOnRefund — reverse revenue bookkeeping', () => {
    it('clears salesEligibleAt and voids PENDING_RECONCILE', async () => {
      orderRepo.findById.mockResolvedValue({
        ...baseOrder,
        salesEligibleAt: daysAfterDelivered(RMA_WINDOW_DAYS),
      });
      settlementRepo.findByOrderId.mockResolvedValue({
        id: 'set-1',
        status: SettlementStatus.PENDING_RECONCILE,
      });

      await service.clearOnRefund('order-1');

      // C1-1: the period the order was counted in is remembered for TEAM / GLOBAL reversal
      expect(orderRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          salesEligibleAt: null,
          salesEligibleBeforeRefundAt: daysAfterDelivered(RMA_WINDOW_DAYS),
        }),
        undefined,
      );
      expect(settlementRepo.updateStatusByIds).toHaveBeenCalledWith(
        ['set-1'],
        SettlementStatus.VOIDED,
        undefined,
      );
    });

    it('does not void INCLUDED_IN_PAYOUT — audit only (manual Acc)', async () => {
      orderRepo.findById.mockResolvedValue({
        ...baseOrder,
        salesEligibleAt: daysAfterDelivered(RMA_WINDOW_DAYS),
      });
      settlementRepo.findByOrderId.mockResolvedValue({
        id: 'set-2',
        status: SettlementStatus.INCLUDED_IN_PAYOUT,
      });

      await service.clearOnRefund('order-1');

      expect(orderRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ salesEligibleAt: null }),
        undefined,
      );
      expect(settlementRepo.updateStatusByIds).not.toHaveBeenCalled();
      expect(audit.info).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'settlement.refund_after_payout',
          meta: expect.objectContaining({
            status: SettlementStatus.INCLUDED_IN_PAYOUT,
          }),
        }),
      );
    });

    it('does not void PAID_OUT — audit only', async () => {
      orderRepo.findById.mockResolvedValue({
        ...baseOrder,
        salesEligibleAt: daysAfterDelivered(RMA_WINDOW_DAYS),
      });
      settlementRepo.findByOrderId.mockResolvedValue({
        id: 'set-3',
        status: SettlementStatus.PAID_OUT,
      });

      await service.clearOnRefund('order-1');

      expect(settlementRepo.updateStatusByIds).not.toHaveBeenCalled();
      expect(audit.info).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'settlement.refund_after_payout',
        }),
      );
    });

    it('no-op when order missing', async () => {
      orderRepo.findById.mockResolvedValue(null);
      await service.clearOnRefund('missing');
      expect(orderRepo.save).not.toHaveBeenCalled();
      expect(settlementRepo.updateStatusByIds).not.toHaveBeenCalled();
    });
  });

  describe('processDue — cron backfill gate', () => {
    it('marks only candidates that pass markEligibleIfReady', async () => {
      const find = jest.fn().mockResolvedValue([
        { id: 'order-a' },
        { id: 'order-b' },
        { id: 'order-c' },
      ]);
      dataSource.getRepository.mockReturnValue({ find });

      const mark = jest
        .spyOn(service, 'markEligibleIfReady')
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false) // e.g. still has RMA
        .mockResolvedValueOnce(true);

      const count = await service.processDue(50);

      expect(find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: OrderStatus.DELIVERED,
          }),
          take: 50,
        }),
      );
      expect(mark).toHaveBeenCalledTimes(3);
      expect(count).toBe(2);
      mark.mockRestore();
    });
  });
});
