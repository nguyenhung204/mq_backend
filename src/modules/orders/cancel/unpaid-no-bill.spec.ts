import { OrderStatus } from '../../../common/constants/order-status';
import { ORDER_UNPAID_NO_BILL_EXPIRE_HOURS } from '../../../common/constants/order.constants';
import {
  isAwaitingUnpaidProof,
  unpaidNoBillCutoffAt,
  unpaidNoBillDueAt,
} from './unpaid-no-bill';

describe('unpaid-no-bill', () => {
  it('cutoff is exactly 72 elapsed hours before now', () => {
    const now = new Date('2026-08-24T10:00:00.000Z');
    expect(unpaidNoBillCutoffAt(now).toISOString()).toBe(
      '2026-08-21T10:00:00.000Z',
    );
    expect(ORDER_UNPAID_NO_BILL_EXPIRE_HOURS).toBe(72);
  });

  it('dueAt is createdAt + 72h regardless of calendar TZ', () => {
    const created = new Date('2026-08-21T19:00:00.000Z'); // 03:00 GMT+8 next day
    expect(unpaidNoBillDueAt(created).toISOString()).toBe(
      '2026-08-24T19:00:00.000Z',
    );
  });

  it('is awaiting only while PENDING with no bill ever uploaded', () => {
    expect(
      isAwaitingUnpaidProof({
        status: OrderStatus.PENDING,
        paymentProofUrl: null,
      }),
    ).toBe(true);
    expect(
      isAwaitingUnpaidProof({
        status: OrderStatus.PENDING,
        paymentProofUrl: 'https://example/proof.jpg',
      }),
    ).toBe(false);
    expect(
      isAwaitingUnpaidProof({
        status: OrderStatus.PAID,
        paymentProofUrl: null,
      }),
    ).toBe(false);
    expect(
      isAwaitingUnpaidProof({
        status: OrderStatus.PENDING,
        paymentProofUrl: null,
        paymentFirstProofAt: new Date('2026-08-01T00:00:00.000Z'),
        paymentProofPurgedAt: new Date('2026-09-30T00:00:00.000Z'),
      }),
    ).toBe(false);
  });
});
