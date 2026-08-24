import { OrderStatus } from '../../../common/constants/order-status';
import { OrderExpiryJob } from './order-expiry.job';

describe('OrderExpiryJob', () => {
  const orderRepo = {
    findUnpaidNoBillExpired: jest.fn(),
    findStaleProofPendingReview: jest.fn(),
  };
  const cancelService = {
    cancelExpiredPending: jest.fn(),
  };
  const offPlatformPayment = {
    escalateStaleProof: jest.fn(),
  };
  const fulfillmentComplaints = {
    findPaidNoShipOverdue: jest.fn(),
    escalatePaidNoShip: jest.fn(),
  };
  const logger = { info: jest.fn(), error: jest.fn() };

  const job = new OrderExpiryJob(
    orderRepo as never,
    cancelService as never,
    offPlatformPayment as never,
    fulfillmentComplaints as never,
    logger as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    orderRepo.findUnpaidNoBillExpired.mockResolvedValue([]);
    orderRepo.findStaleProofPendingReview.mockResolvedValue([]);
    fulfillmentComplaints.findPaidNoShipOverdue.mockResolvedValue([]);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('hourly SLA uses createdAt + 72h cutoff (not calendar UTC days)', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-08-24T10:00:00.000Z'));

    await job.runHourlyPaymentSla();

    expect(orderRepo.findUnpaidNoBillExpired).toHaveBeenCalledWith(
      new Date('2026-08-21T10:00:00.000Z'),
      100,
    );
    expect(orderRepo.findStaleProofPendingReview).toHaveBeenCalled();
  });

  it('hourly cancels overdue unpaid-no-bill orders', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-08-24T10:00:00.000Z'));
    const expired = {
      id: 'ord-1',
      status: OrderStatus.PENDING,
      createdAt: new Date('2026-08-21T09:00:00.000Z'),
    };
    orderRepo.findUnpaidNoBillExpired.mockResolvedValue([expired]);

    await job.runHourlyPaymentSla();

    expect(cancelService.cancelExpiredPending).toHaveBeenCalledWith(
      'ord-1',
      expect.stringContaining('72 hours'),
    );
  });

  it('daily 03:00 still retries unpaid cancel and escalates paid-no-ship', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-08-24T19:00:00.000Z'));

    await job.expirePendingOrders();

    expect(orderRepo.findUnpaidNoBillExpired).toHaveBeenCalledWith(
      new Date('2026-08-21T19:00:00.000Z'),
      100,
    );
    expect(fulfillmentComplaints.findPaidNoShipOverdue).toHaveBeenCalled();
  });
});
