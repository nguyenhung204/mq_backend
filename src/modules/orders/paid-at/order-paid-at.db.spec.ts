import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { dropScratchDb, openScratchDb } from '../../../common/testing/scratch-db';
import { OrderPaidAtHistory1724780000000 } from '../../../database/migrations/1724780000000-OrderPaidAtHistory';
import { SystemSettings1724700000000 } from '../../../database/migrations/1724700000000-SystemSettings';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { DividendLockService } from '../../dividend/dividend-lock.service';
import { OrderPaidAtHistory } from '../entities/order-paid-at-history.entity';
import { Order } from '../entities/order.entity';
import { OrderPaidAtService } from './order-paid-at.service';

/** C1-9 on real Postgres: boundary lock, no side effects beyond paid_at + history, append-only history. */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('order paid_at edit (C1-9, real DB)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  let svc: OrderPaidAtService;
  const audit = { info: jest.fn(), error: jest.fn() };
  const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const ADMIN = { id: U(900) } as unknown as AuthUser;
  // fixed clock: 2026-11-15 11:00 Taipei (Q4 2026); Q3 2026 ended 2026-09-30 and is long locked (XX null = 0)
  const NOW = new Date('2026-11-15T03:00:00.000Z');
  let seq = 0;

  beforeAll(async () => {
    ds = await openScratchDb('t_paid_at', { entities: [Order, OrderPaidAtHistory], synchronize: true });
    const qr = ds.createQueryRunner();
    // the history table and the settings tables come from the migrations (triggers included)
    await qr.query('DROP TABLE IF EXISTS "order_paid_at_history"');
    for (const m of [new SystemSettings1724700000000(), new OrderPaidAtHistory1724780000000()]) {
      await m.up(qr);
      await m.up(qr); // idempotent
    }
    await qr.release();
    svc = new OrderPaidAtService(ds, new DividendLockService(ds), audit as never);
    svc.now = () => NOW;
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_paid_at');
  });
  beforeEach(() => jest.clearAllMocks());

  async function order(over: Record<string, unknown> = {}) {
    seq += 1;
    const id = U(1000 + seq);
    await ds.getRepository(Order).insert({
      regionCode: 'TW',
      id, code: `P${seq}`, buyerId: U(1), shopId: U(2), status: 'DELIVERED',
      subtotal: '100.00', shippingFee: '0.00', total: '100.00',
      paymentMethod: 'OFF_PLATFORM', shippingAddress: { fullName: 'a' },
      createdAt: new Date('2026-01-01T00:00:00Z'),
      paidAt: new Date('2026-11-01T02:00:00Z'),
      salesEligibleAt: new Date('2026-11-09T02:00:00Z'),
      ...over,
    } as never);
    return id;
  }
  const row = async (id: string) => (await ds.query('SELECT paid_at, sales_eligible_at, status, total FROM orders WHERE id = $1', [id]))[0];

  it('changes only paid_at: sales_eligible_at, status and amounts are untouched; one history row with who/when/old/new/why; audited', async () => {
    const id = await order();
    const before = await row(id);
    const r = await svc.edit(ADMIN, id, '2026-10-20T04:00:00.000Z', 'proof shows 20 Oct');
    expect(r).toMatchObject({ changed: true, oldPaidAt: '2026-11-01T02:00:00.000Z', newPaidAt: '2026-10-20T04:00:00.000Z', touchesSalesEligibility: false });
    const after = await row(id);
    expect(new Date(after.paid_at).toISOString()).toBe('2026-10-20T04:00:00.000Z');
    expect(after.sales_eligible_at).toEqual(before.sales_eligible_at);
    expect({ ...after, paid_at: 0 }).toEqual({ ...before, paid_at: 0 });
    const hist = await svc.history(id);
    expect(hist).toHaveLength(1);
    expect(hist[0]).toMatchObject({ changedBy: ADMIN.id, oldPaidAt: '2026-11-01T02:00:00.000Z', newPaidAt: '2026-10-20T04:00:00.000Z', reason: 'proof shows 20 Oct' });
    expect(audit.info).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'admin.order.paid_at.update', actorId: ADMIN.id, resourceId: id, reason: 'proof shows 20 Oct' }),
    );
  });

  it('the same value is a no-op: no history row, no audit', async () => {
    const id = await order();
    const r = await svc.edit(ADMIN, id, '2026-11-01T02:00:00.000Z', 'same');
    expect(r.changed).toBe(false);
    expect(await svc.history(id)).toEqual([]);
    expect(audit.info).not.toHaveBeenCalled();
  });

  it('refuses to move an order OUT of a locked quarter, INTO a locked quarter, and allows a move inside one quarter even if locked', async () => {
    const inLocked = await order({ paidAt: new Date('2026-09-20T02:00:00Z') }); // Q3, locked
    await expect(svc.edit(ADMIN, inLocked, '2026-10-02T02:00:00.000Z', 'out of Q3')).rejects.toMatchObject({
      response: { error: { code: 'DIVIDEND_QUARTER_LOCKED', details: expect.objectContaining({ quarter: '2026Q3' }) } },
    });
    const open = await order({ paidAt: new Date('2026-10-05T02:00:00Z') }); // Q4, open
    await expect(svc.edit(ADMIN, open, '2026-09-30T02:00:00.000Z', 'into Q3')).rejects.toMatchObject({
      response: { error: { code: 'DIVIDEND_QUARTER_LOCKED' } },
    });
    // inside the locked quarter: it does not cross a boundary
    await svc.edit(ADMIN, inLocked, '2026-08-02T02:00:00.000Z', 'same quarter');
    // between two open quarters would also be fine, here Q4 -> Q4
    await svc.edit(ADMIN, open, '2026-11-10T02:00:00.000Z', 'same open quarter');
    // nothing was written by the refused attempts
    expect(new Date((await row(open)).paid_at).toISOString()).toBe('2026-11-10T02:00:00.000Z');
    expect(await svc.history(open)).toHaveLength(1);
  });

  it('the quarter boundary is the Asia/Taipei one: 2026-09-30T16:00Z is already Q4', async () => {
    const id = await order({ paidAt: new Date('2026-10-20T00:00:00Z') });
    await svc.edit(ADMIN, id, '2026-09-30T16:00:00.000Z', 'first instant of Q4 in Taipei');
    await expect(svc.edit(ADMIN, id, '2026-09-30T15:59:59.000Z', 'last second of Q3')).rejects.toMatchObject({
      response: { error: { code: 'DIVIDEND_QUARTER_LOCKED' } },
    });
  });

  it('a raised edit window keeps the quarter open: Q3 moves are allowed while XX covers them', async () => {
    await ds.query(`INSERT INTO system_settings (key, value) VALUES ('dividendEditWindowDays', '90'::jsonb)`);
    await ds.query(
      `INSERT INTO system_settings_history (key, old_value, new_value, reason, at) VALUES ('dividendEditWindowDays', 'null'::jsonb, '90'::jsonb, 't', '2000-01-01T00:00:00Z')`,
    );
    try {
      const id = await order({ paidAt: new Date('2026-09-20T02:00:00Z') });
      await svc.edit(ADMIN, id, '2026-10-02T02:00:00.000Z', 'Q3 still editable (XX=90)');
    } finally {
      await ds.query(`DELETE FROM system_settings WHERE key = 'dividendEditWindowDays'`);
      await ds.query(`ALTER TABLE system_settings_history DISABLE TRIGGER USER`);
      await ds.query(`DELETE FROM system_settings_history WHERE key = 'dividendEditWindowDays'`);
      await ds.query(`ALTER TABLE system_settings_history ENABLE TRIGGER USER`);
    }
  });

  it('validation: unknown order, unpaid order, future date, before the order existed', async () => {
    await expect(svc.edit(ADMIN, U(777777), '2026-11-01T00:00:00.000Z', 'x')).rejects.toMatchObject({ response: { error: { code: 'ORDER_NOT_FOUND' } } });
    const unpaid = await order({ paidAt: null });
    await expect(svc.edit(ADMIN, unpaid, '2026-11-01T00:00:00.000Z', 'x')).rejects.toMatchObject({ response: { error: { code: 'ORDER_PAID_AT_INVALID' } } });
    const id = await order();
    await expect(svc.edit(ADMIN, id, '2026-11-15T03:00:00.001Z', 'x')).rejects.toMatchObject({ response: { error: { code: 'ORDER_PAID_AT_INVALID' } } });
    await expect(svc.edit(ADMIN, id, '2025-12-31T23:59:59.000Z', 'x')).rejects.toMatchObject({ response: { error: { code: 'ORDER_PAID_AT_INVALID' } } });
    for (const bad of ['2026-10-20', '2026-10-20T04:00:00', '2026-10-20 04:00:00Z', '2026-10-20T04:00Z+', '']) {
      await expect(svc.edit(ADMIN, id, bad, 'x')).rejects.toMatchObject({ response: { error: { code: 'ORDER_PAID_AT_INVALID' } } });
    }
    for (const impossible of ['2026-02-30T10:00:00Z', '2026-10-20T24:00:00Z', '2026-13-01T10:00:00Z', '2026-04-31T10:00:00Z', '2026-10-20T10:60:00Z', '2026-10-00T10:00:00Z', '2025-02-29T10:00:00Z']) {
      await expect(svc.edit(ADMIN, id, impossible, 'x')).rejects.toMatchObject({ response: { error: { code: 'ORDER_PAID_AT_INVALID' } } });
    }
    await svc.edit(ADMIN, id, '2026-10-20T12:00:00+08:00', 'explicit offset is fine');
    await expect(svc.edit(ADMIN, id, 'not a date', 'x')).rejects.toMatchObject({ response: { error: { code: 'ORDER_PAID_AT_INVALID' } } });
    expect(await svc.history(id)).toHaveLength(1);
  });

  it('concurrent edits of one order serialise on the row lock: both land, history chains old -> new', async () => {
    const id = await order();
    const results = await Promise.all([
      svc.edit(ADMIN, id, '2026-10-21T02:00:00.000Z', 'edit A'),
      svc.edit(ADMIN, id, '2026-10-22T02:00:00.000Z', 'edit B'),
    ]);
    expect(results.every((r) => r.changed)).toBe(true);
    const hist = (await svc.history(id)).reverse();
    expect(hist).toHaveLength(2);
    expect(hist[1].oldPaidAt).toBe(hist[0].newPaidAt); // the second writer saw the first one's value
    expect(new Date((await row(id)).paid_at).toISOString()).toBe(hist[1].newPaidAt);
  });

  it('history is append-only: UPDATE, DELETE and TRUNCATE are rejected', async () => {
    const id = await order();
    await svc.edit(ADMIN, id, '2026-10-21T02:00:00.000Z', 'edit');
    await expect(ds.query(`UPDATE order_paid_at_history SET reason = 'x'`)).rejects.toThrow(/append-only/);
    await expect(ds.query(`DELETE FROM order_paid_at_history`)).rejects.toThrow(/append-only/);
    await expect(ds.query(`TRUNCATE order_paid_at_history`)).rejects.toThrow(/append-only/);
  });

  it('down drops only its own objects and can be re-applied', async () => {
    const qr = ds.createQueryRunner();
    const m = new OrderPaidAtHistory1724780000000();
    await m.down(qr);
    await expect(ds.query('SELECT 1 FROM order_paid_at_history')).rejects.toThrow();
    await ds.query('SELECT 1 FROM orders LIMIT 1'); // orders untouched
    await m.up(qr);
    await ds.query('SELECT 1 FROM order_paid_at_history');
    await qr.release();
  });
});
