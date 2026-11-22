import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { dropScratchDb, openScratchDb } from '../../../common/testing/scratch-db';
import { OrderProofFile, OrderProofKind } from '../entities/order-proof-file.entity';
import { OrderStatusHistory } from '../entities/order-status-history.entity';
import { Order } from '../entities/order.entity';
import { RmaRequest } from '../entities/rma-request.entity';
import { OrderProofFileRepository } from './order-proof-file.repository';
import { proofDeletableFrom, proofNoticeDueFrom } from './proof-retention';

/**
 * R7: the SQL of the repository (Taipei date + 2 years + 1 day, Feb-29 rule) must agree with
 * the pure function used by the job guard and the order view. Gated on TEST_DB_URL.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('payment proof retention SQL vs proofDeletableFrom (R7 + C1-5)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  let repo: OrderProofFileRepository;
  const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  beforeAll(async () => {
    ds = await openScratchDb('t_proof_ret', {
      entities: [Order, OrderProofFile, OrderStatusHistory, RmaRequest],
      synchronize: true,
    });
    repo = new OrderProofFileRepository(ds.getRepository(OrderProofFile));
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_proof_ret');
  });
  beforeEach(async () => {
    await ds.query('DELETE FROM rma_requests');
    await ds.query('DELETE FROM order_status_history');
    await ds.query('DELETE FROM order_proof_files');
    await ds.query('DELETE FROM orders');
  });

  let seq = 100;
  async function seed(status: string, deliveredAt: Date | null, kind = OrderProofKind.PAYMENT, closedAt?: Date) {
    seq += 1;
    const orderId = U(seq);
    await ds.getRepository(Order).insert({
      regionCode: 'TW',
      id: orderId, code: `T${seq}`, buyerId: U(1), shopId: U(2), status,
      subtotal: '10.00', shippingFee: '0.00', total: '10.00',
      paymentMethod: 'OFF_PLATFORM', shippingAddress: { fullName: 'a' }, deliveredAt,
    } as never);
    await ds.getRepository(OrderProofFile).insert({
      kind, orderId, url: `https://cdn/${seq}.webp`, uploadedAt: new Date('2020-01-01T00:00:00Z'),
    } as never);
    if (closedAt) {
      await ds.getRepository(OrderStatusHistory).insert({
        orderId, fromStatus: 'PAID', toStatus: status, createdAt: closedAt,
      } as never);
    }
    return orderId;
  }
  const ids = (rows: OrderProofFile[]) => rows.map((r) => r.orderId);

  const CASES = [
    '2026-11-15T04:00:00Z', // plain
    '2026-11-14T16:00:00Z', // 15 Nov 00:00 Taipei
    '2026-11-15T15:59:59Z', // 15 Nov 23:59:59 Taipei
    '2026-11-15T16:00:00Z', // 16 Nov 00:00 Taipei
    '2024-02-29T04:00:00Z', // leap day
    '2024-02-28T16:00:00Z', // 29 Feb 00:00 Taipei (UTC still 28 Feb)
    '2024-02-29T16:00:00Z', // 1 Mar 00:00 Taipei
    '2023-02-28T04:00:00Z',
    '2028-02-29T10:00:00Z', // next leap day
    '2025-12-31T20:00:00Z', // 1 Jan 2026 in Taipei
  ];

  it.each(CASES)('purge window of a bill completed at %s matches proofDeletableFrom', async (iso) => {
    const completed = new Date(iso);
    const orderId = await seed('DELIVERED', completed);
    const from = proofDeletableFrom(completed);
    expect(ids(await repo.findPaymentDueForPurge(new Date(from.getTime() - 1)))).toEqual([]);
    expect(ids(await repo.findPaymentDueForPurge(from))).toEqual([orderId]);
  });

  it.each(CASES)('the one notice of a bill completed at %s is due in [deletion - 30 days, deletion day)', async (iso) => {
    const completed = new Date(iso);
    const orderId = await seed('DELIVERED', completed);
    const n30 = proofNoticeDueFrom(completed, 30);
    const del = proofDeletableFrom(completed);
    expect(ids(await repo.findPaymentDueForNotice(30, new Date(n30.getTime() - 1)))).toEqual([]);
    expect(ids(await repo.findPaymentDueForNotice(30, n30))).toEqual([orderId]);
    expect(ids(await repo.findPaymentDueForNotice(30, new Date(del.getTime() - 1)))).toEqual([orderId]);
    expect(ids(await repo.findPaymentDueForNotice(30, del))).toEqual([]);
  });

  it('a stamped notice is not returned again; a stamp from before the window (old 1-year schedule) does not count', async () => {
    const completed = new Date('2026-11-15T04:00:00Z');
    const orderId = await seed('DELIVERED', completed);
    const at = proofNoticeDueFrom(completed, 30);
    const file = (await repo.findPaymentDueForNotice(30, at))[0];
    await repo.stampPaymentNotice(30, [file.id], at);
    expect(await repo.findPaymentDueForNotice(30, at)).toEqual([]);
    // stamped a year earlier under the previous rule: due again
    await ds.query(`UPDATE order_proof_files SET notice_before_30d_at = $1`, [new Date('2027-10-17T00:00:00Z')]);
    expect(ids(await repo.findPaymentDueForNotice(30, at))).toEqual([orderId]);
  });

  it('the one-year anniversary is no longer a deletion day', async () => {
    const completed = new Date('2026-11-15T04:00:00Z');
    await seed('DELIVERED', completed);
    expect(await repo.findPaymentDueForPurge(new Date('2027-11-16T00:00:00Z'))).toEqual([]);
    expect(await repo.findPaymentDueForPurge(new Date('2028-11-15T16:00:00Z'))).toHaveLength(1);
  });

  it.each(['CANCELLED', 'REFUNDED', 'REFUND_APPROVED'])(
    '%s order: 2 years from its latest cancel/refund history row, the same notice window',
    async (status) => {
      const closed = new Date('2025-03-10T04:00:00Z');
      const orderId = await seed(status, null, OrderProofKind.PAYMENT, closed);
      // an older, different history row must not move the date
      await ds.getRepository(OrderStatusHistory).insert({
        orderId, fromStatus: 'PENDING', toStatus: 'PAID', createdAt: new Date('2025-03-01T00:00:00Z'),
      } as never);
      const del = proofDeletableFrom(closed);
      expect(await repo.findClosedAt(orderId)).toEqual(closed);
      expect(await repo.findPaymentDueForPurge(new Date(del.getTime() - 1))).toEqual([]);
      expect(ids(await repo.findPaymentDueForPurge(del))).toEqual([orderId]);
      expect(ids(await repo.findPaymentDueForNotice(30, proofNoticeDueFrom(closed, 30)))).toEqual([orderId]);
      expect(await repo.findPaymentDueForNotice(30, new Date(proofNoticeDueFrom(closed, 30).getTime() - 1))).toEqual([]);
    },
  );

  it('a closed order without a history row falls back to updated_at; a DELIVERED order uses delivered_at, never history', async () => {
    const o1 = await seed('CANCELLED', null);
    await ds.query(`UPDATE orders SET updated_at = $1 WHERE id = $2`, [new Date('2025-05-05T04:00:00Z'), o1]);
    expect(ids(await repo.findPaymentDueForPurge(proofDeletableFrom(new Date('2025-05-05T04:00:00Z'))))).toEqual([o1]);
    const o2 = await seed('DELIVERED', new Date('2025-06-06T04:00:00Z'), OrderProofKind.PAYMENT, new Date('2020-01-01T00:00:00Z'));
    expect(ids(await repo.findPaymentDueForPurge(proofDeletableFrom(new Date('2025-06-06T04:00:00Z')))).includes(o2)).toBe(true);
    expect(await repo.findClosedAt(o2)).not.toBeNull(); // history exists but is irrelevant for DELIVERED
  });

  it('in-flight orders and DELIVERED without delivered_at are never returned, however far in the future', async () => {
    const far = new Date('2099-01-01T00:00:00Z');
    for (const status of ['PENDING', 'PAID', 'CONFIRMED', 'PACKED', 'SHIPPED']) {
      await seed(status, new Date('2020-01-01T00:00:00Z'));
    }
    await seed('DELIVERED', null);
    expect(await repo.findPaymentDueForPurge(far)).toEqual([]);
    expect(await repo.findPaymentDueForNotice(30, far)).toEqual([]);
  });

  it('payment proofs are no longer served by the upload-based queries at all (RMA files only)', async () => {
    const now = new Date('2026-11-15T00:00:00Z');
    for (const status of ['CANCELLED', 'REFUNDED', 'REFUND_APPROVED', 'DELIVERED']) {
      await seed(status, null);
    }
    expect(await repo.findDueForPurge(now)).toEqual([]);
    expect(await repo.findDueForRemind(now)).toEqual([]);
    expect(await repo.findDueForNotice(now)).toEqual([]);
  });

  it('RMA files are served only by the legacy upload-based queries, payment files only by the new ones', async () => {
    const now = new Date('2026-11-15T00:00:00Z');
    const pay = await seed('DELIVERED', new Date('2020-01-01T00:00:00Z'));
    const rma = await seed('DELIVERED', new Date('2020-01-01T00:00:00Z'), OrderProofKind.RMA_EVIDENCE);
    expect(ids(await repo.findDueForPurge(now))).toEqual([rma]); // uploaded 2020: legacy 60 days long gone
    expect(ids(await repo.findPaymentDueForPurge(now))).toEqual([pay]);
  });

  it('an order with an OPEN RMA (any active status) is not due for purge or notice; a terminal one is', async () => {
    const completed = new Date('2020-01-01T04:00:00Z');
    const open = await seed('DELIVERED', completed);
    const done = await seed('DELIVERED', completed);
    for (const [o, status] of [[open, 'DISPUTED'], [done, 'COMPLETED']] as const) {
      await ds.query(
        `INSERT INTO rma_requests (id, order_id, buyer_id, shop_id, status, reason, bank_info) VALUES (gen_random_uuid(), $1, $2, $2, $3, 'r', '{}')`,
        [o, U(1), status],
      );
    }
    const far = new Date('2099-01-01T00:00:00Z');
    expect(ids(await repo.findPaymentDueForPurge(far))).toEqual([done]);
    expect(ids(await repo.findPaymentDueForNotice(30, new Date(proofNoticeDueFrom(completed, 30).getTime() + 1000)))).toEqual([done]);
  });
});
