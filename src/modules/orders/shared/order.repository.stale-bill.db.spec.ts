import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { dropScratchDb, openScratchDb } from '../../../common/testing/scratch-db';
import { Order } from '../entities/order.entity';
import { OrderRepository } from './order.repository';

/** R5: the candidate query and the per-day reminder claim on real Postgres. Gated on TEST_DB_URL. */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('OrderRepository stale-bill queries (R5)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  let repo: OrderRepository;
  const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const T0 = new Date('2026-11-10T00:00:00Z');

  beforeAll(async () => {
    ds = await openScratchDb('t_stale_bill', {
      entities: [Order],
      synchronize: true,
    });
    repo = new OrderRepository(ds.getRepository(Order));
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_stale_bill');
  });
  beforeEach(async () => {
    await ds.query('DELETE FROM orders');
  });

  async function seed(n: number, over: Record<string, unknown> = {}) {
    await ds.getRepository(Order).insert({
      regionCode: 'TW',
      id: U(n), code: `T${n}`, buyerId: U(1), shopId: U(2), status: 'PENDING',
      subtotal: '10.00', shippingFee: '0.00', total: '10.00',
      paymentMethod: 'OFF_PLATFORM', shippingAddress: { fullName: 'a' },
      paymentProofUrl: 'https://cdn/p.webp', paymentFirstProofAt: T0,
      ...over,
    } as never);
    return U(n);
  }

  it('returns only PENDING orders with a live, unpurged, unrejected bill at or before the cut', async () => {
    const ok = await seed(10);
    await seed(11, { status: 'PAID' });
    await seed(12, { paymentProofUrl: null });
    await seed(13, { paymentFirstProofAt: null });
    await seed(14, { paymentProofPurgedAt: T0 });
    await seed(15, { paymentRejectedReason: 'blurry' });
    await seed(16, { paymentFirstProofAt: new Date(T0.getTime() + 1) });
    const rows = await repo.findStaleBillCandidates({ firstProofBefore: T0 });
    expect(rows.map((r) => r.id)).toEqual([ok]);
  });

  it('clock after a rejection: proof d0, reject d1, re-upload d9, N = 7 -> not a candidate until d16; no rejection -> first proof', async () => {
    const D = (n: number) => new Date(Date.UTC(2026, 10, 1 + n, 2, 0, 0));
    const cut = (day: number) => new Date(D(day).getTime() - 7 * 86_400_000);
    const re = await seed(30, { paymentFirstProofAt: D(0), paymentProofUploadedAt: D(9), paymentRejectCount: 1 });
    const plain = await seed(31, { paymentFirstProofAt: D(0), paymentProofUploadedAt: D(9), paymentRejectCount: 0 });
    const ids = async (day: number) =>
      (await repo.findStaleBillCandidates({ firstProofBefore: cut(day) })).map((o) => o.id).sort();
    expect(await ids(9)).toEqual([plain]);
    expect(await ids(15)).toEqual([plain]);
    expect(await ids(16)).toEqual([re, plain].sort());
  });

  it('staff reject (count 0) + re-upload d9, N = 7: not a candidate until d16, escalated or not (real DB)', async () => {
    const D = (n: number) => new Date(Date.UTC(2026, 10, 1 + n, 2, 0, 0));
    const cut = (day: number) => new Date(D(day).getTime() - 7 * 86_400_000);
    const plain = await seed(50, { paymentFirstProofAt: D(0), paymentProofUploadedAt: D(9), paymentReuploadedAt: D(9), paymentRejectCount: 0 });
    const esc = await seed(51, { paymentFirstProofAt: D(0), paymentProofUploadedAt: D(9), paymentReuploadedAt: D(9), paymentRejectCount: 0, paymentEscalatedAt: D(3) });
    const old = await seed(52, { paymentFirstProofAt: D(0), paymentProofUploadedAt: D(0), paymentRejectCount: 0 });
    const ids = async (day: number) =>
      (await repo.findStaleBillCandidates({ firstProofBefore: cut(day) })).map((o) => o.id).sort();
    expect(await ids(10)).toEqual([old]);
    expect(await ids(15)).toEqual([old]);
    expect(await ids(16)).toEqual([plain, esc, old].sort());
  });

  it('F20: the documented backfill SQL (docs/deployment.md) stamps only staff-rejected + re-uploaded PENDING bills, once', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const doc = (require('fs') as typeof import('fs')).readFileSync(require('path').join(__dirname, '../../../../docs/deployment.md'), 'utf8');
    const sql = /```sql\n\s*(UPDATE orders\n\s+SET payment_reuploaded_at[\s\S]*?);\s*\n\s*```/.exec(doc)?.[1];
    expect(sql).toBeDefined();
    const D = (n: number) => new Date(Date.UTC(2026, 10, 1 + n, 2, 0, 0));
    const rejected = [{ url: 'u1', uploadedAt: D(0).toISOString(), rejectedReason: 'wrong amount' }];
    const plainHist = [{ url: 'u1', uploadedAt: D(0).toISOString(), rejectedReason: null }];
    const target = await seed(60, { paymentFirstProofAt: D(0), paymentProofUploadedAt: D(9), paymentRejectCount: 0, paymentProofHistory: rejected });
    await seed(61, { paymentFirstProofAt: D(0), paymentProofUploadedAt: D(9), paymentRejectCount: 0, paymentProofHistory: plainHist }); // plain replacement
    await seed(62, { paymentFirstProofAt: D(0), paymentProofUploadedAt: D(9), paymentRejectCount: 0, paymentProofHistory: [] });
    await seed(63, { status: 'PAID', paymentFirstProofAt: D(0), paymentProofUploadedAt: D(9), paymentRejectCount: 0, paymentProofHistory: rejected });
    await seed(64, { paymentFirstProofAt: D(0), paymentProofUploadedAt: D(9), paymentRejectCount: 0, paymentProofHistory: rejected, paymentReuploadedAt: D(5) });
    await ds.query(sql as string);
    await ds.query(sql as string); // idempotent
    const rows = await ds.query(`SELECT id, payment_reuploaded_at AS at FROM orders WHERE code LIKE 'T6%' ORDER BY code`);
    const stamped = rows.filter((r: { at: Date | null }) => r.at !== null).map((r: { id: string }) => r.id).sort();
    expect(stamped).toEqual([target, U(64)].sort());
    expect(new Date(rows.find((r: { id: string }) => r.id === target).at).toISOString()).toBe(D(9).toISOString());
    expect(new Date(rows.find((r: { id: string }) => r.id === U(64)).at).toISOString()).toBe(D(5).toISOString()); // untouched
  });

  it('a released claim can be claimed again the same day, but only while it still holds that day', async () => {
    const id = await seed(40);
    expect(await repo.claimStaleBillReminder(id, '2026-11-15')).toBe(true);
    expect(await repo.claimStaleBillReminder(id, '2026-11-15')).toBe(false);
    await repo.releaseStaleBillReminder(id, '2026-11-14', null); // not today's claim: untouched
    expect(await repo.claimStaleBillReminder(id, '2026-11-15')).toBe(false);
    await repo.releaseStaleBillReminder(id, '2026-11-15', null);
    expect(await repo.claimStaleBillReminder(id, '2026-11-15')).toBe(true);
  });

  it('keyset-pages by id', async () => {
    for (let i = 20; i < 25; i += 1) await seed(i);
    const p1 = await repo.findStaleBillCandidates({ firstProofBefore: T0, limit: 2 });
    const p2 = await repo.findStaleBillCandidates({ firstProofBefore: T0, limit: 2, afterId: p1[1].id });
    const p3 = await repo.findStaleBillCandidates({ firstProofBefore: T0, limit: 2, afterId: p2[1].id });
    expect([...p1, ...p2, ...p3].map((r) => r.id)).toEqual([20, 21, 22, 23, 24].map(U));
  });

  it('claims the reminder once per Taipei day, also under concurrency; never for a non-PENDING order', async () => {
    const id = await seed(30);
    const claims = await Promise.all(
      Array.from({ length: 6 }, () => repo.claimStaleBillReminder(id, '2026-11-15')),
    );
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await repo.claimStaleBillReminder(id, '2026-11-15')).toBe(false);
    expect(await repo.claimStaleBillReminder(id, '2026-11-14')).toBe(false); // never goes backwards
    expect(await repo.claimStaleBillReminder(id, '2026-11-16')).toBe(true);
    const [r] = await ds.query('SELECT stale_bill_reminded_on::text AS d FROM orders WHERE id = $1', [id]);
    expect(r.d).toBe('2026-11-16');
    const paid = await seed(31, { status: 'PAID' });
    expect(await repo.claimStaleBillReminder(paid, '2026-11-15')).toBe(false);
  });
});
