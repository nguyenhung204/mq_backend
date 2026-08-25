import { NotificationType } from '../../../common/constants/notification-type';
import { OrderProofKind } from '../entities/order-proof-file.entity';
import { OrderProofRetentionJob } from './order-proof-retention.job';

describe('OrderProofRetentionJob', () => {
  const proofFiles = {
    findDueForPurge: jest.fn(),
    findDueForRemind: jest.fn(),
    findDueForNotice: jest.fn(),
    stampPurge: jest.fn(),
    stampNotice45: jest.fn(),
    stampNotice30: jest.fn(),
  };
  const orderRepo = {
    findById: jest.fn(),
    save: jest.fn(async (o: unknown) => o),
  };
  const rmaRepo = {
    findByIds: jest.fn().mockResolvedValue([]),
    save: jest.fn(async (r: unknown) => r),
  };
  const paymentImages = { tryDeleteByUrl: jest.fn().mockResolvedValue(true) };
  const rmaImages = { tryDeleteUrls: jest.fn().mockResolvedValue(true) };
  const orderNotify = {
    toUser: jest.fn(),
    toShopOwner: jest.fn(),
    dispatch: jest.fn(),
  };
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

  const job = new OrderProofRetentionJob(
    proofFiles as never,
    orderRepo as never,
    rmaRepo as never,
    paymentImages as never,
    rmaImages as never,
    orderNotify as never,
    logger as never,
  );

  const order = {
    id: 'order-1',
    code: 'ORD-1',
    buyerId: 'buyer-1',
    shopId: 'shop-1',
    paymentProofUrl: 'https://cdn.example/p.webp',
    paymentProofHistory: [] as Array<{ url: string | null; uploadedAt: string }>,
  };

  const file = {
    id: 'file-1',
    kind: OrderProofKind.PAYMENT,
    orderId: 'order-1',
    rmaId: null,
    url: 'https://cdn.example/p.webp',
    uploadedAt: new Date('2026-06-20T00:00:00.000Z'),
    notice30At: null,
    notice45At: null,
    purgedAt: null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    proofFiles.findDueForPurge.mockResolvedValue([]);
    proofFiles.findDueForRemind.mockResolvedValue([]);
    proofFiles.findDueForNotice.mockResolvedValue([]);
    orderRepo.findById.mockResolvedValue({ ...order });
    rmaRepo.findByIds.mockResolvedValue([]);
    paymentImages.tryDeleteByUrl.mockResolvedValue(true);
  });

  it('sends day-30 then day-45 without duplicating the first notice', async () => {
    proofFiles.findDueForNotice.mockResolvedValueOnce([{ ...file, id: 'n30' }]);
    await job.notifyMilestone(30);
    expect(proofFiles.stampNotice30).toHaveBeenCalledWith(['n30'], expect.any(Date));
    expect(orderNotify.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: NotificationType.ORDER_PROOF_RETENTION_WARNING,
        meta: expect.objectContaining({
          milestone: '30',
          daysLeft: '30',
          orderId: 'order-1',
        }),
      }),
    );
    expect(orderNotify.dispatch).toHaveBeenCalledTimes(1);

    proofFiles.findDueForRemind.mockResolvedValueOnce([{ ...file, id: 'n45' }]);
    await job.notifyMilestone(45);
    expect(proofFiles.stampNotice45).toHaveBeenCalledWith(['n45'], expect.any(Date));
    expect(orderNotify.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: NotificationType.ORDER_PROOF_RETENTION_WARNING,
        meta: expect.objectContaining({ milestone: '45', daysLeft: '15' }),
      }),
    );
    expect(orderNotify.dispatch).toHaveBeenCalledTimes(2);
  });

  it('deletes S3 and stamps purge on day 60', async () => {
    proofFiles.findDueForPurge.mockResolvedValueOnce([{ ...file }]);
    await job.purgeDue();
    expect(paymentImages.tryDeleteByUrl).toHaveBeenCalledWith(file.url);
    expect(orderRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentProofUrl: null,
        paymentProofPurgedAt: expect.any(Date),
      }),
    );
    expect(proofFiles.stampPurge).toHaveBeenCalledWith(['file-1'], expect.any(Date));
    expect(orderNotify.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: NotificationType.ORDER_PROOF_PURGED,
        meta: expect.objectContaining({ orderId: 'order-1' }),
      }),
    );
  });

  it('does not stamp purged when S3 delete fails', async () => {
    paymentImages.tryDeleteByUrl.mockResolvedValueOnce(false);
    proofFiles.findDueForPurge.mockResolvedValueOnce([{ ...file }]);
    await job.purgeDue();
    expect(orderRepo.save).not.toHaveBeenCalled();
    expect(proofFiles.stampPurge).not.toHaveBeenCalled();
    expect(orderNotify.dispatch).not.toHaveBeenCalled();
  });
});
