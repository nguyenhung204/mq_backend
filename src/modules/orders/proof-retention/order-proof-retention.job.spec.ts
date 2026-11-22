import { NotificationType } from '../../../common/constants/notification-type';
import { OrderStatus } from '../../../common/constants/order-status';
import { OrderProofKind } from '../entities/order-proof-file.entity';
import { OrderProofRetentionJob } from './order-proof-retention.job';

describe('OrderProofRetentionJob', () => {
  const proofFiles = {
    findDueForPurge: jest.fn(),
    findDueForRemind: jest.fn(),
    findDueForNotice: jest.fn(),
    findPaymentDueForPurge: jest.fn(),
    findPaymentDueForNotice: jest.fn(),
    findClosedAt: jest.fn(),
    stampPurge: jest.fn(),
    stampNotice45: jest.fn(),
    stampNotice30: jest.fn(),
    stampPaymentNotice: jest.fn(),
  };
  const orderRepo = { findById: jest.fn(), save: jest.fn() };
  const rmaRepo = { findByIds: jest.fn(), save: jest.fn(), findActiveByOrderId: jest.fn(), mutateProofFields: jest.fn() };
  const paymentImages = { tryDeleteByUrl: jest.fn() };
  const rmaImages = { tryDeleteUrls: jest.fn() };
  const orderNotify = { toUser: jest.fn(), toShopOwner: jest.fn(), dispatch: jest.fn() };
  const managerSave = jest.fn();
  const managerFindOne = jest.fn();
  const dataSource = { transaction: jest.fn() };
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

  const job = new OrderProofRetentionJob(
    proofFiles as never,
    orderRepo as never,
    rmaRepo as never,
    paymentImages as never,
    rmaImages as never,
    orderNotify as never,
    dataSource as never,
    logger as never,
  );

  // completed 2024-11-15 (Taipei) -> + 2 years + 1 day = deletable from 2026-11-16 00:00 Taipei = 2026-11-15T16:00Z
  const deliveredOrder = {
    id: 'order-1',
    code: 'ORD-1',
    buyerId: 'buyer-1',
    shopId: 'shop-1',
    status: OrderStatus.DELIVERED,
    deliveredAt: new Date('2024-11-15T04:00:00Z'),
    paymentProofUrl: 'https://cdn.example/p.webp',
    paymentProofHistory: [] as Array<{ url: string | null; uploadedAt: string }>,
  };
  const DELETABLE = new Date('2026-11-15T16:00:00Z');

  const file = {
    id: 'file-1',
    kind: OrderProofKind.PAYMENT,
    orderId: 'order-1',
    rmaId: null,
    url: 'https://cdn.example/p.webp',
    uploadedAt: new Date('2025-11-10T00:00:00Z'),
    notice30At: null,
    notice45At: null,
    purgedAt: null,
  };

  beforeEach(() => {
    for (const group of [
      proofFiles, orderRepo, rmaRepo, paymentImages, rmaImages, orderNotify, logger,
    ]) {
      for (const fn of Object.values(group)) (fn as jest.Mock).mockReset();
    }
    managerSave.mockReset();
    managerFindOne.mockReset();
    dataSource.transaction.mockReset();
    proofFiles.findDueForPurge.mockResolvedValue([]);
    proofFiles.findDueForRemind.mockResolvedValue([]);
    proofFiles.findDueForNotice.mockResolvedValue([]);
    proofFiles.findPaymentDueForPurge.mockResolvedValue([]);
    proofFiles.findPaymentDueForNotice.mockResolvedValue([]);
    proofFiles.findClosedAt.mockResolvedValue(null);
    orderRepo.findById.mockResolvedValue({ ...deliveredOrder });
    rmaRepo.findByIds.mockResolvedValue([]);
    rmaRepo.findActiveByOrderId.mockResolvedValue(null);
    rmaRepo.save.mockImplementation(async (r: unknown) => r);
    paymentImages.tryDeleteByUrl.mockResolvedValue(true);
    rmaImages.tryDeleteUrls.mockResolvedValue(true);
    managerSave.mockImplementation(async (_e: unknown, o: unknown) => o);
    managerFindOne.mockImplementation(async () => ({ ...(await orderRepo.findById()) }));
    dataSource.transaction.mockImplementation(async (fn: (m: unknown) => Promise<unknown>) =>
      fn({ findOne: managerFindOne, save: managerSave }),
    );
  });

  describe('C1-5 payment-proof notice (ONE, 30 days before the deletion day)', () => {
    it('sends the 30-day notice once and stamps it', async () => {
      proofFiles.findPaymentDueForNotice.mockResolvedValueOnce([{ ...file, id: 'n30' }]);
      await job.notifyPaymentNotice(30, DELETABLE);
      expect(proofFiles.findPaymentDueForNotice).toHaveBeenCalledWith(30, DELETABLE);
      expect(proofFiles.stampPaymentNotice).toHaveBeenCalledWith(30, ['n30'], DELETABLE);
      expect(orderNotify.dispatch).toHaveBeenCalledTimes(1);
      expect(orderNotify.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: NotificationType.ORDER_PROOF_RETENTION_WARNING,
          meta: expect.objectContaining({ milestone: '30', daysLeft: '30', orderId: 'order-1' }),
        }),
      );
      // nothing due on the next run (the repository filters stamped rows)
      await job.notifyPaymentNotice(30, DELETABLE);
      expect(orderNotify.dispatch).toHaveBeenCalledTimes(1);
    });

    it('the legacy 30/45-day upload-based notices no longer apply to payment files (RMA only)', async () => {
      proofFiles.findDueForNotice.mockResolvedValueOnce([
        { ...file, id: 'rma-n30', kind: OrderProofKind.RMA_EVIDENCE, rmaId: 'rma-1' },
      ]);
      await job.notifyMilestone(30);
      expect(proofFiles.stampNotice30).toHaveBeenCalledWith(['rma-n30'], expect.any(Date));
      expect(proofFiles.stampPaymentNotice).not.toHaveBeenCalled();
    });

    it('runDailyRetention runs the purge and the notice stages with one clock reading, and no 15-day notice any more', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(DELETABLE);
      try {
        await job.runDailyRetention();
      } finally {
        jest.useRealTimers();
      }
      expect(proofFiles.findPaymentDueForPurge).toHaveBeenCalledWith(DELETABLE);
      expect(proofFiles.findDueForRemind).toHaveBeenCalledWith(DELETABLE);
      expect(proofFiles.findDueForNotice).toHaveBeenCalledWith(DELETABLE);
      expect(proofFiles.findPaymentDueForNotice).toHaveBeenCalledTimes(1);
      expect(proofFiles.findPaymentDueForNotice).toHaveBeenCalledWith(30, DELETABLE);
    });
  });

  describe('R7 purge', () => {
    it('deletes S3 and stamps purge on the deletion day of a DELIVERED order', async () => {
      proofFiles.findPaymentDueForPurge.mockResolvedValueOnce([{ ...file }]);
      await job.purgeDue(DELETABLE);
      expect(paymentImages.tryDeleteByUrl).toHaveBeenCalledWith(file.url);
      expect(managerSave).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ paymentProofUrl: null, paymentProofPurgedAt: DELETABLE }),
      );
      expect(proofFiles.stampPurge).toHaveBeenCalledWith(['file-1'], DELETABLE);
      expect(orderNotify.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: NotificationType.ORDER_PROOF_PURGED }),
      );
    });

    it('keeps the file one millisecond before the deletion day starts (Taipei midnight)', async () => {
      proofFiles.findPaymentDueForPurge.mockResolvedValueOnce([{ ...file }]);
      await job.purgeDue(new Date(DELETABLE.getTime() - 1));
      expect(paymentImages.tryDeleteByUrl).not.toHaveBeenCalled();
      expect(proofFiles.stampPurge).not.toHaveBeenCalled();
    });

    it.each([
      OrderStatus.PENDING,
      OrderStatus.PAID,
      OrderStatus.CONFIRMED,
      OrderStatus.PACKED,
      OrderStatus.SHIPPED,
    ])('never purges the bill of an in-flight %s order even if a query returned it', async (status) => {
      orderRepo.findById.mockResolvedValue({ ...deliveredOrder, status });
      proofFiles.findPaymentDueForPurge.mockResolvedValueOnce([
        { ...file },
        { ...file, id: 'h1', kind: OrderProofKind.PAYMENT_HISTORY, url: 'https://cdn.example/old.webp' },
      ]);
      await job.purgeDue(new Date('2040-01-01T00:00:00Z'));
      expect(paymentImages.tryDeleteByUrl).not.toHaveBeenCalled();
      expect(managerSave).not.toHaveBeenCalled();
      expect(proofFiles.stampPurge).not.toHaveBeenCalled();
    });

    describe('C1-5: orders that closed without completion: 2 years from the cancel / refund date', () => {
      const closedAt = new Date('2024-12-01T04:00:00Z'); // deletable from 2026-12-02 00:00 Taipei
      const FROM = new Date('2026-12-01T16:00:00Z');
      it.each([OrderStatus.CANCELLED, OrderStatus.REFUND_APPROVED, OrderStatus.REFUNDED])(
        'a %s order: the bill and its history are purged from the 2-year deletion day of the cancel/refund date',
        async (status) => {
          orderRepo.findById.mockResolvedValue({ ...deliveredOrder, status });
          proofFiles.findClosedAt.mockResolvedValue(closedAt);
          proofFiles.findPaymentDueForPurge.mockResolvedValueOnce([
            { ...file },
            { ...file, id: 'h1', kind: OrderProofKind.PAYMENT_HISTORY, url: 'https://cdn.example/old.webp' },
          ]);
          await job.purgeDue(FROM);
          expect(paymentImages.tryDeleteByUrl).toHaveBeenCalledTimes(2);
          expect(proofFiles.stampPurge).toHaveBeenCalledWith(['file-1', 'h1'], FROM);
        },
      );

      it('kept one millisecond before that day, and kept when the cancel date is unknown', async () => {
        orderRepo.findById.mockResolvedValue({ ...deliveredOrder, status: OrderStatus.CANCELLED });
        proofFiles.findClosedAt.mockResolvedValue(closedAt);
        proofFiles.findPaymentDueForPurge.mockResolvedValueOnce([{ ...file }]);
        await job.purgeDue(new Date(FROM.getTime() - 1));
        proofFiles.findClosedAt.mockResolvedValue(null);
        proofFiles.findPaymentDueForPurge.mockResolvedValueOnce([{ ...file }]);
        await job.purgeDue(new Date('2099-01-01T00:00:00Z'));
        expect(paymentImages.tryDeleteByUrl).not.toHaveBeenCalled();
        expect(proofFiles.stampPurge).not.toHaveBeenCalled();
      });

      it('a DELIVERED order never asks for a cancel date and is not purged by an upload-based path', async () => {
        proofFiles.findDueForPurge.mockResolvedValueOnce([{ ...file, uploadedAt: new Date('2020-01-01T00:00:00Z') }]);
        await job.purgeDue(new Date('2026-11-01T00:00:00Z')); // before the deletion day
        expect(proofFiles.findClosedAt).not.toHaveBeenCalled();
        expect(paymentImages.tryDeleteByUrl).not.toHaveBeenCalled();
      });
    });

    it('never purges the bill of an order with an OPEN RMA / dispute, however old; purges it once the RMA is terminal', async () => {
      rmaRepo.findActiveByOrderId.mockResolvedValue({ id: 'rma-open', status: 'DISPUTED' });
      proofFiles.findPaymentDueForPurge.mockResolvedValueOnce([{ ...file }]);
      await job.purgeDue(new Date('2040-01-01T00:00:00Z'));
      expect(paymentImages.tryDeleteByUrl).not.toHaveBeenCalled();
      expect(proofFiles.stampPurge).not.toHaveBeenCalled();
      rmaRepo.findActiveByOrderId.mockResolvedValue(null);
      proofFiles.findPaymentDueForPurge.mockResolvedValueOnce([{ ...file }]);
      await job.purgeDue(DELETABLE);
      expect(paymentImages.tryDeleteByUrl).toHaveBeenCalledTimes(1);
    });

    it('F5: a closed order WITHOUT a status-history row falls back to updated_at, like the SQL', async () => {
      orderRepo.findById.mockResolvedValue({ ...deliveredOrder, status: OrderStatus.CANCELLED, updatedAt: new Date('2024-12-01T04:00:00Z') });
      proofFiles.findClosedAt.mockResolvedValue(null);
      proofFiles.findPaymentDueForPurge.mockResolvedValueOnce([{ ...file }]);
      await job.purgeDue(new Date('2026-12-01T16:00:00Z')); // 2 years + 1 day after updated_at
      expect(paymentImages.tryDeleteByUrl).toHaveBeenCalledTimes(1);
    });

    it('never purges a DELIVERED order that has no delivered_at, or a missing order', async () => {
      orderRepo.findById.mockResolvedValueOnce({ ...deliveredOrder, deliveredAt: null });
      proofFiles.findPaymentDueForPurge.mockResolvedValueOnce([{ ...file }]);
      await job.purgeDue(new Date('2040-01-01T00:00:00Z'));
      orderRepo.findById.mockResolvedValueOnce(null);
      proofFiles.findPaymentDueForPurge.mockResolvedValueOnce([{ ...file }]);
      await job.purgeDue(new Date('2040-01-01T00:00:00Z'));
      expect(paymentImages.tryDeleteByUrl).not.toHaveBeenCalled();
    });

    it('does not stamp purged when the S3 delete fails', async () => {
      paymentImages.tryDeleteByUrl.mockResolvedValueOnce(false);
      proofFiles.findPaymentDueForPurge.mockResolvedValueOnce([{ ...file }]);
      await job.purgeDue(DELETABLE);
      expect(managerSave).not.toHaveBeenCalled();
      expect(proofFiles.stampPurge).not.toHaveBeenCalled();
      expect(orderNotify.dispatch).not.toHaveBeenCalled();
    });

    it('purges superseded bill history of a completed order on the same day', async () => {
      proofFiles.findPaymentDueForPurge.mockResolvedValueOnce([
        { ...file, id: 'h1', kind: OrderProofKind.PAYMENT_HISTORY, url: 'https://cdn.example/old.webp' },
      ]);
      await job.purgeDue(DELETABLE);
      expect(paymentImages.tryDeleteByUrl).toHaveBeenCalledWith('https://cdn.example/old.webp');
      expect(proofFiles.stampPurge).toHaveBeenCalledWith(['h1'], DELETABLE);
    });

    it('RMA files keep the legacy upload-based purge, independent of the order status; applied to the FRESH row, proof columns only, never a full save', async () => {
      orderRepo.findById.mockResolvedValue({ ...deliveredOrder, status: OrderStatus.REFUNDED });
      proofFiles.findDueForPurge.mockResolvedValueOnce([
        { ...file, id: 'e1', kind: OrderProofKind.RMA_EVIDENCE, rmaId: 'rma-1', url: 'https://cdn.example/e.webp' },
      ]);
      rmaRepo.mutateProofFields.mockImplementation(async (_id: string, mutate: (r: unknown) => unknown) =>
        mutate({ id: 'rma-1', status: 'COMPLETED', evidenceUrls: ['https://cdn.example/e.webp', 'https://cdn.example/new.webp'], evidencePurgedCount: 0 }),
      );
      await job.purgeDue(DELETABLE);
      expect(rmaImages.tryDeleteUrls).toHaveBeenCalledWith(['https://cdn.example/e.webp']);
      expect(rmaRepo.mutateProofFields).toHaveBeenCalledTimes(1);
      expect(rmaRepo.mutateProofFields.mock.calls[0][0]).toBe('rma-1');
      const patch = (await rmaRepo.mutateProofFields.mock.results[0].value) as Record<string, unknown>;
      expect(patch).toEqual({ evidenceUrls: ['https://cdn.example/new.webp'], evidencePurgedCount: 1 }); // a newer upload survives, no status
      expect(rmaRepo.save).not.toHaveBeenCalled();
      expect(proofFiles.stampPurge).toHaveBeenCalledWith(['e1'], DELETABLE);
    });

    it('M10: applies the purge to the freshly locked row, not the early read', async () => {
      managerFindOne.mockImplementation(async () => ({
        ...deliveredOrder,
        status: OrderStatus.REFUND_APPROVED,
        paymentProofUrl: 'https://cdn.example/new.webp',
      }));
      proofFiles.findPaymentDueForPurge.mockResolvedValueOnce([{ ...file }]);
      await job.purgeDue(DELETABLE);
      const saved = managerSave.mock.calls[0][1] as Record<string, unknown>;
      expect(saved.status).toBe(OrderStatus.REFUND_APPROVED);
      expect(saved.paymentProofUrl).toBe('https://cdn.example/new.webp');
    });
  });
});
