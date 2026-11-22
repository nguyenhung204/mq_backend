import { OrderStatus } from '../../../common/constants/order-status';
import { FakeLockDb } from '../../../common/testing/fake-lock-db';
import { Order } from '../entities/order.entity';
import { OrderProofKind } from '../entities/order-proof-file.entity';
import { OrderProofRetentionJob } from './order-proof-retention.job';

/** RJ02: the purge must write through a row lock, not over a concurrent change. */
describe('OrderProofRetentionJob purge vs concurrent writer (RJ02)', () => {
  const url = 'https://cdn/p.webp';
  const file = {
    id: 'f1',
    kind: OrderProofKind.PAYMENT,
    orderId: 'o1',
    rmaId: null,
    url,
    uploadedAt: new Date('2026-01-01'),
  };

  async function race(startCancelAfterTicks: number) {
    const db = new FakeLockDb();
    db.seed(Order, {
      id: 'o1',
      code: 'ORD-1',
      buyerId: 'b',
      shopId: 's',
      status: OrderStatus.DELIVERED,
      deliveredAt: new Date('2025-01-01T00:00:00Z'),
      paymentProofUrl: url,
      paymentProofPurgedAt: null,
      paymentProofHistory: [],
      cancelReason: null,
    });
    const job = new OrderProofRetentionJob(
      {
        findDueForPurge: jest.fn(async () => []),
        findPaymentDueForPurge: jest.fn(async () => [{ ...file }]),
        stampPurge: jest.fn(),
      } as never,
      { findById: jest.fn((id: string) => db.read(Order, id)) } as never,
      { findByIds: jest.fn(async () => []), save: jest.fn(), findActiveByOrderId: jest.fn(async () => null) } as never,
      { tryDeleteByUrl: jest.fn(async () => true) } as never,
      { tryDeleteUrls: jest.fn(async () => true) } as never,
      { dispatch: jest.fn() } as never,
      db as never,
      { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never,
    );
    // a concurrent writer (cancel) locks the row, then commits CANCELLED
    const cancel = async () => {
      for (let i = 0; i < startCancelAfterTicks; i++) {
        await new Promise((r) => setImmediate(r));
      }
      await db.transaction(async (m) => {
        const o = (await m.findOne(Order, {
          where: { id: 'o1' },
          lock: { mode: 'pessimistic_write' },
        }))!;
        o.status = OrderStatus.CANCELLED;
        o.cancelReason = 'cancelled';
        await m.save(Order, o);
      });
    };
    await Promise.all([job.purgeDue(new Date('2027-06-01T00:00:00Z')), cancel()]);
    return db.get<{ status: string; cancelReason: string | null; paymentProofUrl: string | null }>(
      Order,
      'o1',
    );
  }

  it('never overwrites a concurrent CANCELLED with the stale status, at any interleaving', async () => {
    for (let k = 0; k <= 12; k++) {
      const row = await race(k);
      expect(row.status).toBe('CANCELLED');
      expect(row.cancelReason).toBe('cancelled');
    }
  });

  it('still purges the bill reference', async () => {
    const row = await race(40); // writer finishes long after the purge
    expect(row.paymentProofUrl).toBeNull();
  });
});
