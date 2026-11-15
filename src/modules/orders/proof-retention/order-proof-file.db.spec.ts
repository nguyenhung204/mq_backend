import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { dropScratchDb, openScratchDb } from '../../../common/testing/scratch-db';
import { OrderProofFile, OrderProofKind } from '../entities/order-proof-file.entity';
import { Order } from '../entities/order.entity';
import { OrderProofFileRepository } from './order-proof-file.repository';
import { proofDeletableFrom, proofNoticeDueFrom } from './proof-retention';

/**
 * R7: the SQL of the repository (Taipei date + 1 year + 1 day, Feb-29 rule) must agree with
 * the pure function used by the job guard and the order view. Gated on TEST_DB_URL.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('payment proof retention SQL vs proofDeletableFrom (R7)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  let repo: OrderProofFileRepository;
  const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  beforeAll(async () => {
    ds = await openScratchDb('t_proof_ret', {
      entities: [Order, OrderProofFile],
      synchronize: true,
    });
    repo = new OrderProofFileRepository(ds.getRepository(OrderProofFile));
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_proof_ret');
  });
  beforeEach(async () => {
    await ds.query('DELETE FROM order_proof_files');
    await ds.query('DELETE FROM orders');
  });

  let seq = 100;
  async function seed(status: string, deliveredAt: Date | null, kind = OrderProofKind.PAYMENT) {
    seq += 1;
    const orderId = U(seq);
    await ds.getRepository(Order).insert({
      id: orderId, code: `T${seq}`, buyerId: U(1), shopId: U(2), status,
      subtotal: '10.00', shippingFee: '0.00', total: '10.00',
      paymentMethod: 'OFF_PLATFORM', shippingAddress: { fullName: 'a' }, deliveredAt,
    } as never);
    await ds.getRepository(OrderProofFile).insert({
      kind, orderId, url: `https://cdn/${seq}.webp`, uploadedAt: new Date('2020-01-01T00:00:00Z'),
    } as never);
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

  it.each(CASES)('notice windows of a bill completed at %s match proofNoticeDueFrom', async (iso) => {
    const completed = new Date(iso);
    const orderId = await seed('DELIVERED', completed);
    const n30 = proofNoticeDueFrom(completed, 30);
    const n15 = proofNoticeDueFrom(completed, 15);
    const del = proofDeletableFrom(completed);
    // 30-day notice: [n30, n15)
    expect(ids(await repo.findPaymentDueForNotice(30, new Date(n30.getTime() - 1)))).toEqual([]);
    expect(ids(await repo.findPaymentDueForNotice(30, n30))).toEqual([orderId]);
    expect(ids(await repo.findPaymentDueForNotice(30, new Date(n15.getTime() - 1)))).toEqual([orderId]);
    expect(ids(await repo.findPaymentDueForNotice(30, n15))).toEqual([]);
    // 15-day notice: [n15, deletion day)
    expect(ids(await repo.findPaymentDueForNotice(15, new Date(n15.getTime() - 1)))).toEqual([]);
    expect(ids(await repo.findPaymentDueForNotice(15, n15))).toEqual([orderId]);
    expect(ids(await repo.findPaymentDueForNotice(15, new Date(del.getTime() - 1)))).toEqual([orderId]);
    expect(ids(await repo.findPaymentDueForNotice(15, del))).toEqual([]);
  });

  it('a stamped notice is not returned again; a 15-day stamp also closes the 30-day notice', async () => {
    const completed = new Date('2026-11-15T04:00:00Z');
    const orderId = await seed('DELIVERED', completed);
    const at = proofNoticeDueFrom(completed, 30);
    const file = (await repo.findPaymentDueForNotice(30, at))[0];
    await repo.stampPaymentNotice(30, [file.id], at);
    expect(await repo.findPaymentDueForNotice(30, at)).toEqual([]);
    const at15 = proofNoticeDueFrom(completed, 15);
    const f15 = await repo.findPaymentDueForNotice(15, at15);
    expect(ids(f15)).toEqual([orderId]);
    await repo.stampPaymentNotice(15, [file.id], at15);
    expect(await repo.findPaymentDueForNotice(15, at15)).toEqual([]);
  });

  it('non-completed orders and orders without delivered_at are never returned, however far in the future', async () => {
    const far = new Date('2099-01-01T00:00:00Z');
    for (const status of ['PENDING', 'PAID', 'CONFIRMED', 'PACKED', 'SHIPPED', 'CANCELLED', 'REFUND_APPROVED', 'REFUNDED']) {
      await seed(status, new Date('2020-01-01T00:00:00Z'));
    }
    await seed('DELIVERED', null);
    expect(await repo.findPaymentDueForPurge(far)).toEqual([]);
    expect(await repo.findPaymentDueForNotice(30, far)).toEqual([]);
    expect(await repo.findPaymentDueForNotice(15, far)).toEqual([]);
  });

  it('payment proofs of CANCELLED / REFUNDED / REFUND_APPROVED orders follow the upload-based 60/45/30-day queries; in-flight and DELIVERED never do', async () => {
    const now = new Date('2026-11-15T00:00:00Z');
    const closed: string[] = [];
    for (const status of ['CANCELLED', 'REFUNDED', 'REFUND_APPROVED']) {
      closed.push(await seed(status, null));
    }
    for (const status of ['PENDING', 'PAID', 'CONFIRMED', 'PACKED', 'SHIPPED', 'DELIVERED']) {
      await seed(status, new Date('2020-01-01T00:00:00Z'));
    }
    expect(ids(await repo.findDueForPurge(now)).sort()).toEqual([...closed].sort()); // uploaded 2020
    // a bill uploaded 50 days before `now` is in the 45-day reminder window, 35 days in the 30-day notice window
    await ds.query(`UPDATE order_proof_files SET uploaded_at = $1`, [new Date(now.getTime() - 50 * 86_400_000)]);
    expect(ids(await repo.findDueForPurge(now))).toEqual([]);
    expect(ids(await repo.findDueForRemind(now)).sort()).toEqual([...closed].sort());
    await ds.query(`UPDATE order_proof_files SET uploaded_at = $1`, [new Date(now.getTime() - 35 * 86_400_000)]);
    expect(ids(await repo.findDueForNotice(now)).sort()).toEqual([...closed].sort());
    expect(ids(await repo.findDueForRemind(now))).toEqual([]);
  });

  it('RMA files are served only by the legacy upload-based queries, payment files only by the new ones', async () => {
    const now = new Date('2026-11-15T00:00:00Z');
    const pay = await seed('DELIVERED', new Date('2020-01-01T00:00:00Z'));
    const rma = await seed('DELIVERED', new Date('2020-01-01T00:00:00Z'), OrderProofKind.RMA_EVIDENCE);
    expect(ids(await repo.findDueForPurge(now))).toEqual([rma]); // uploaded 2020: legacy 60 days long gone
    expect(ids(await repo.findPaymentDueForPurge(now))).toEqual([pay]);
  });
});
