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
    stampPurge: jest.fn(),
    stampNotice45: jest.fn(),
    stampNotice30: jest.fn(),
    stampPaymentNotice: jest.fn(),
  };
  const orderRepo = { findById: jest.fn(), save: jest.fn() };
  const rmaRepo = { findByIds: jest.fn(), save: jest.fn() };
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

  // completed 2025-11-15 (Taipei) -> deletable from 2026-11-16 00:00 Taipei = 2026-11-15T16:00Z
  const deliveredOrder = {
    id: 'order-1',
    code: 'ORD-1',
    buyerId: 'buyer-1',
    shopId: 'shop-1',
    status: OrderStatus.DELIVERED,
    deliveredAt: new Date('2025-11-15T04:00:00Z'),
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
    orderRepo.findById.mockResolvedValue({ ...deliveredOrder });
    rmaRepo.findByIds.mockResolvedValue([]);
    rmaRepo.save.mockImplementation(async (r: unknown) => r);
    paymentImages.tryDeleteByUrl.mockResolvedValue(true);
    rmaImages.tryDeleteUrls.mockResolvedValue(true);
    managerSave.mockImplementation(async (_e: unknown, o: unknown) => o);
    managerFindOne.mockImplementation(async () => ({ ...(await orderRepo.findById()) }));
    dataSource.transaction.mockImplementation(async (fn: (m: unknown) => Promise<unknown>) =>
      fn({ findOne: managerFindOne, save: managerSave }),
    );
  });

  describe('R7 payment-proof notices (30 and 15 days before the deletion day)', () => {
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

    it('sends the 15-day notice with daysLeft 15', async () => {
      proofFiles.findPaymentDueForNotice.mockResolvedValueOnce([{ ...file, id: 'n15' }]);
      await job.notifyPaymentNotice(15, DELETABLE);
      expect(proofFiles.stampPaymentNotice).toHaveBeenCalledWith(15, ['n15'], DELETABLE);
      expect(orderNotify.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          meta: expect.objectContaining({ daysLeft: '15' }),
          context: expect.objectContaining({ body: expect.stringContaining('in 15 days') }),
        }),
      );
    });

    it('the legacy 30/45-day upload-based notices no longer apply to payment files (RMA only)', async () => {
      proofFiles.findDueForNotice.mockResolvedValueOnce([
        { ...file, id: 'rma-n30', kind: OrderProofKind.RMA_EVIDENCE, rmaId: 'rma-1' },
      ]);
      await job.notifyMilestone(30);
      expect(proofFiles.stampNotice30).toHaveBeenCalledWith(['rma-n30'], expect.any(Date));
      expect(proofFiles.stampPaymentNotice).not.toHaveBeenCalled();
    });

    it('runDailyRetention runs the purge and all four notice stages with one clock reading', async () => {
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
      expect(proofFiles.findPaymentDueForNotice).toHaveBeenCalledWith(15, DELETABLE);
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

    describe('orders that closed without completion: upload-based 60 days, not a year', () => {
      const NOW60 = new Date('2026-11-15T00:00:00Z');
      const old = new Date('2026-09-01T00:00:00Z'); // > 60 days before NOW60
      const recent = new Date('2026-10-20T00:00:00Z'); // < 60 days
      it.each([OrderStatus.CANCELLED, OrderStatus.REFUND_APPROVED, OrderStatus.REFUNDED])(
        'a %s order: the bill and its history are purged once 60 days after upload have passed',
        async (status) => {
          orderRepo.findById.mockResolvedValue({ ...deliveredOrder, status });
          proofFiles.findDueForPurge.mockResolvedValueOnce([
            { ...file, uploadedAt: old },
            { ...file, id: 'h1', kind: OrderProofKind.PAYMENT_HISTORY, url: 'https://cdn.example/old.webp', uploadedAt: old },
          ]);
          await job.purgeDue(NOW60);
          expect(paymentImages.tryDeleteByUrl).toHaveBeenCalledTimes(2);
          expect(proofFiles.stampPurge).toHaveBeenCalledWith(['file-1', 'h1'], NOW60);
        },
      );

      it('a DELIVERED order later REFUNDED is no longer on the 1-year rule', async () => {
        orderRepo.findById.mockResolvedValue({ ...deliveredOrder, status: OrderStatus.REFUNDED });
        proofFiles.findDueForPurge.mockResolvedValueOnce([{ ...file, uploadedAt: old }]);
        await job.purgeDue(NOW60);
        expect(paymentImages.tryDeleteByUrl).toHaveBeenCalledTimes(1);
      });

      it('a closed order whose bill is younger than 60 days is kept', async () => {
        orderRepo.findById.mockResolvedValue({ ...deliveredOrder, status: OrderStatus.CANCELLED });
        proofFiles.findDueForPurge.mockResolvedValueOnce([{ ...file, uploadedAt: recent }]);
        await job.purgeDue(NOW60);
        expect(paymentImages.tryDeleteByUrl).not.toHaveBeenCalled();
        expect(proofFiles.stampPurge).not.toHaveBeenCalled();
      });

      it('a DELIVERED order is never purged through the upload-based path, however old the bill', async () => {
        orderRepo.findById.mockResolvedValue({ ...deliveredOrder, deliveredAt: new Date('2026-06-01T00:00:00Z') });
        proofFiles.findDueForPurge.mockResolvedValueOnce([{ ...file, uploadedAt: old }]);
        await job.purgeDue(NOW60);
        expect(paymentImages.tryDeleteByUrl).not.toHaveBeenCalled();
      });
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

    it('RMA files keep the legacy upload-based purge, independent of the order status', async () => {
      orderRepo.findById.mockResolvedValue({ ...deliveredOrder, status: OrderStatus.REFUNDED });
      rmaRepo.findByIds.mockResolvedValue([
        { id: 'rma-1', evidenceUrls: ['https://cdn.example/e.webp'], evidencePurgedCount: 0 },
      ]);
      proofFiles.findDueForPurge.mockResolvedValueOnce([
        { ...file, id: 'e1', kind: OrderProofKind.RMA_EVIDENCE, rmaId: 'rma-1', url: 'https://cdn.example/e.webp' },
      ]);
      await job.purgeDue(DELETABLE);
      expect(rmaImages.tryDeleteUrls).toHaveBeenCalledWith(['https://cdn.example/e.webp']);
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
