import { OrderStatus } from '../../../common/constants/order-status';
import { refundCaseRecorderStub } from '../../../common/testing/refund-case-recorder.stub';
import { PaymentMethod } from '../../../common/constants/payment-method';
import { FakeLockDb } from '../../../common/testing/fake-lock-db';
import { Order } from '../entities/order.entity';
import { OrderCancelService } from './order-cancel.service';

/** R5: auto-cancel of a PENDING order whose bill the seller left unhandled (pessimistic reload rules). */
const FIRST_PROOF = new Date('2026-11-10T02:00:00Z');
const BEFORE = new Date('2026-11-12T02:00:00Z'); // threshold cut: first proof must be <= this

const base = {
  id: 'o1',
  code: 'ORD-1',
  buyerId: 'buyer',
  shopId: 'shop',
  status: OrderStatus.PENDING,
  total: '1234.50',
  currency: 'TWD',
  paymentMethod: PaymentMethod.OFF_PLATFORM,
  paymentProofUrl: 'https://cdn/p.webp' as string | null,
  paymentFirstProofAt: FIRST_PROOF as Date | null,
  paymentProofPurgedAt: null as Date | null,
  paymentRejectedReason: null as string | null,
  paymentEscalatedAt: null,
  cancelReason: null as string | null,
};

function setup(over: Record<string, unknown> = {}) {
  const db = new FakeLockDb();
  db.seed(Order, { ...base, ...over });
  const stock = { release: jest.fn() };
  const dispatch = jest.fn();
  const mail = { send: jest.fn() };
  const audit = { info: jest.fn(), error: jest.fn() };
  const history = { insert: jest.fn() };
  const orderRepo = {
    save: jest.fn(async (o: Order, m: { save: (e: unknown, r: unknown) => Promise<unknown> }) => m.save(Order, o)),
  };
  const service = new OrderCancelService(
    db as never,
    orderRepo as never,
    { findByOrderId: jest.fn(async () => [{ variantId: 'v', warehouseId: 'w', quantity: 2 }]) } as never,
    history as never,
    stock as never,
    {} as never,
    {} as never,
    { findById: jest.fn(async () => ({ email: 'b@x.io' })) } as never,
    { dispatch } as never,
    mail as never,
    audit as never,
    refundCaseRecorderStub() as never,
  );
  return { db, service, stock, dispatch, mail, audit, history };
}
const row = (db: FakeLockDb) => db.get<{ status: string; cancelReason: string | null }>(Order, 'o1');

describe('cancelStaleBill', () => {
  it('cancels, releases stock once, writes history, audits as a money action and notifies buyer and seller', async () => {
    const s = setup();
    await expect(s.service.cancelStaleBill('o1', BEFORE, 2)).resolves.toBe(true);
    expect(row(s.db)).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'Auto-cancelled: payment proof not handled by the seller for 2 days',
    });
    expect(s.stock.release).toHaveBeenCalledTimes(1);
    expect(s.history.insert).toHaveBeenCalledWith(
      expect.objectContaining({ fromStatus: 'PENDING', toStatus: 'CANCELLED', actorId: null }),
      expect.anything(),
    );
    expect(s.db.inserted).toHaveLength(0); // PENDING: no refund obligation
    expect(s.audit.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'order.auto_cancel_stale_bill',
        resourceId: 'o1',
        meta: expect.objectContaining({ thresholdDays: 2, shopId: 'shop', buyerId: 'buyer' }),
      }),
    );
    expect(s.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'ORDER_CANCELLED',
        context: expect.objectContaining({ shopId: 'shop', buyerId: 'buyer', skipUserId: null }),
      }),
    );
    expect(s.mail.send).toHaveBeenCalledWith(expect.objectContaining({ template: 'ORDER_CANCELLED' }));
  });

  it.each([
    ['not PENDING (PAID)', { status: OrderStatus.PAID }],
    ['not PENDING (CANCELLED)', { status: OrderStatus.CANCELLED }],
    ['no bill', { paymentProofUrl: null }],
    ['no first-proof stamp', { paymentFirstProofAt: null }],
    ['first proof newer than the threshold cut', { paymentFirstProofAt: new Date('2026-11-12T02:00:00.001Z') }],
    ['bill purged by retention', { paymentProofPurgedAt: new Date('2026-11-11T00:00:00Z') }],
    ['seller already rejected the bill', { paymentRejectedReason: 'blurry' }],
  ])('does nothing when the locked row is %s', async (_label, over) => {
    const s = setup(over);
    await expect(s.service.cancelStaleBill('o1', BEFORE, 2)).resolves.toBe(false);
    expect(s.stock.release).not.toHaveBeenCalled();
    expect(s.audit.info).not.toHaveBeenCalled();
    expect(s.dispatch).not.toHaveBeenCalled();
    expect(row(s.db).cancelReason).toBeNull();
  });

  it('returns false for a missing order', async () => {
    const s = setup();
    await expect(s.service.cancelStaleBill('nope', BEFORE, 2)).resolves.toBe(false);
  });

  it('first proof exactly on the threshold counts as stale (>= N days)', async () => {
    const s = setup({ paymentFirstProofAt: BEFORE });
    await expect(s.service.cancelStaleBill('o1', BEFORE, 2)).resolves.toBe(true);
  });

  it('two concurrent runs cancel once and release stock once', async () => {
    const s = setup();
    const results = await Promise.all([
      s.service.cancelStaleBill('o1', BEFORE, 2),
      s.service.cancelStaleBill('o1', BEFORE, 2),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(s.stock.release).toHaveBeenCalledTimes(1);
    expect(s.audit.info).toHaveBeenCalledTimes(1);
  });

  it('a notification failure does not undo the cancel and is audited', async () => {
    const s = setup();
    s.dispatch.mockRejectedValueOnce(new Error('center down'));
    await expect(s.service.cancelStaleBill('o1', BEFORE, 2)).resolves.toBe(true);
    expect(row(s.db).status).toBe('CANCELLED');
    expect(s.audit.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'order.auto_cancel_stale_bill.notify' }),
    );
  });

  /** A concurrent writer takes the row lock and moves the order on (seller confirms / rejects). */
  async function race(change: Partial<Record<string, unknown>>, startWriterAfterTicks: number) {
    const s = setup();
    const writer = async () => {
      for (let i = 0; i < startWriterAfterTicks; i += 1) await new Promise((r) => setImmediate(r));
      await s.db.transaction(async (m) => {
        const o = (await m.findOne(Order, { where: { id: 'o1' }, lock: { mode: 'pessimistic_write' } }))!;
        if (o.status !== OrderStatus.PENDING) return; // writer yields to a committed cancel
        Object.assign(o, change);
        await m.save(Order, o);
      });
    };
    await Promise.all([s.service.cancelStaleBill('o1', BEFORE, 2), writer()]);
    return s;
  }

  it('seller confirming the payment concurrently: never both cancelled and paid, stock released only if cancelled', async () => {
    for (let k = 0; k <= 12; k += 1) {
      const s = await race({ status: OrderStatus.PAID }, k);
      const st = row(s.db).status;
      expect(['PAID', 'CANCELLED']).toContain(st);
      expect(s.stock.release).toHaveBeenCalledTimes(st === 'CANCELLED' ? 1 : 0);
    }
  });

  it('seller rejecting the bill concurrently: either the reject wins (no cancel) or the cancel wins (writer sees CANCELLED)', async () => {
    for (let k = 0; k <= 12; k += 1) {
      const s = await race({ paymentRejectedReason: 'blurry' }, k);
      const r = row(s.db);
      if (r.status === 'CANCELLED') expect(s.stock.release).toHaveBeenCalledTimes(1);
      else expect(s.stock.release).not.toHaveBeenCalled();
    }
  });

  describe('clock after a rejection (proof d0, reject d1, re-upload d9, N = 7)', () => {
    const D = (n: number) => new Date(Date.UTC(2026, 10, 1 + n, 2, 0, 0));
    const cut = (nowDay: number) => new Date(D(nowDay).getTime() - 7 * 86_400_000);
    const rejectedThenReuploaded = {
      paymentFirstProofAt: D(0),
      paymentProofUploadedAt: D(9),
      paymentRejectCount: 1,
      paymentRejectedReason: null, // cleared by the re-upload
    };

    it('is NOT cancelled on day 9 or day 15, but is on day 16 (7 days after the re-upload)', async () => {
      const s = setup(rejectedThenReuploaded);
      await expect(s.service.cancelStaleBill('o1', cut(9), 7)).resolves.toBe(false);
      await expect(s.service.cancelStaleBill('o1', cut(15), 7)).resolves.toBe(false);
      expect(row(s.db).status).toBe('PENDING');
      expect(s.stock.release).not.toHaveBeenCalled();
      await expect(s.service.cancelStaleBill('o1', cut(16), 7)).resolves.toBe(true);
    });

    it('control: without a rejection the first proof is still the clock', async () => {
      const s = setup({ paymentFirstProofAt: D(0), paymentProofUploadedAt: D(9), paymentRejectCount: 0 });
      await expect(s.service.cancelStaleBill('o1', cut(7), 7)).resolves.toBe(true);
    });
  });

  describe('clock after a STAFF rejection (count stays 0) and re-upload, escalated or not', () => {
    const D = (n: number) => new Date(Date.UTC(2026, 10, 1 + n, 2, 0, 0));
    const cut = (nowDay: number) => new Date(D(nowDay).getTime() - 7 * 86_400_000);
    it.each([[false], [true]])('escalated=%s: not cancelled on d10 or d15, cancelled on d16', async (escalated) => {
      const s = setup({
        paymentFirstProofAt: D(0),
        paymentProofUploadedAt: D(9),
        paymentReuploadedAt: D(9),
        paymentRejectCount: 0,
        paymentRejectedReason: null,
        paymentEscalatedAt: escalated ? D(3) : null,
      });
      await expect(s.service.cancelStaleBill('o1', cut(10), 7)).resolves.toBe(false);
      await expect(s.service.cancelStaleBill('o1', cut(15), 7)).resolves.toBe(false);
      await expect(s.service.cancelStaleBill('o1', cut(16), 7)).resolves.toBe(true);
    });
  });
});

