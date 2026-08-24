import { OrderStatus } from '../../../common/constants/order-status';
import { PaymentMethod } from '../../../common/constants/payment-method';
import { Order } from '../entities/order.entity';
import { toOrderView } from './order.mapper';

describe('toOrderView unpaidProofDueAt', () => {
  const base = {
    id: 'o1',
    code: 'ORD-1',
    buyerId: 'b1',
    shopId: 's1',
    subtotal: '10',
    shippingFee: '0',
    total: '10',
    currency: 'TWD',
    displayCurrency: 'VND',
    fxRate: null,
    fxAsOf: null,
    displayTotal: null,
    paymentMethod: PaymentMethod.OFF_PLATFORM,
    shippingAddress: { fullName: 'A', phone: '1', line1: 'x', city: 'HN', country: 'VN' },
    cancelReason: null,
    paidAt: null,
    paymentProofUploadedAt: null,
    paymentFirstProofAt: null,
    paymentProofPurgedAt: null,
    paymentRejectedReason: null,
    paymentRejectCount: 0,
    paymentDisputeReason: null,
    paymentProofHistory: [],
    paymentEscalatedAt: null,
    fulfillmentEscalatedAt: null,
    deliveredAt: null,
    salesEligibleAt: null,
    isJoining: false,
    note: null,
    createdAt: new Date('2026-08-21T10:00:00.000Z'),
    updatedAt: new Date('2026-08-21T10:00:00.000Z'),
  } as unknown as Order;

  it('exposes createdAt + 72h while PENDING with no bill', () => {
    const view = toOrderView(
      { ...base, status: OrderStatus.PENDING, paymentProofUrl: null },
      [],
    );
    expect(view.unpaidProofDueAt?.toISOString()).toBe('2026-08-24T10:00:00.000Z');
  });

  it('clears deadline after proof upload', () => {
    const view = toOrderView(
      {
        ...base,
        status: OrderStatus.PENDING,
        paymentProofUrl: 'https://example/p.jpg',
      },
      [],
    );
    expect(view.unpaidProofDueAt).toBeNull();
  });

  it('maps purged bill as placeholder, not unpaid / never uploaded', () => {
    const purgedAt = new Date('2026-10-20T10:00:00.000Z');
    const view = toOrderView(
      {
        ...base,
        status: OrderStatus.PENDING,
        paymentProofUrl: null,
        paymentFirstProofAt: new Date('2026-08-21T10:00:00.000Z'),
        paymentProofUploadedAt: new Date('2026-08-21T10:00:00.000Z'),
        paymentProofPurgedAt: purgedAt,
      },
      [],
    );
    expect(view.unpaidProofDueAt).toBeNull();
    expect(view.paymentProofUrl).toBeNull();
    expect(view.paymentProofPurgedAt).toEqual(purgedAt);
    expect(view.paymentProofRetention.status).toBe('purged');
  });
});
