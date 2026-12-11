import { OrderStatus } from '../../common/constants/order-status';
import { refundCaseRecorderStub } from '../../common/testing/refund-case-recorder.stub';
import { PaymentMethod } from '../../common/constants/payment-method';
import { UserRole } from '../../common/constants/user-role';
import {
  ForbiddenActionException,
  OrderNotCancellableException,
  OrderPaymentNotPendingException,
} from '../../common/errors/domain.exceptions';
import { FakeLockDb } from '../../common/testing/fake-lock-db';
import { OrderCancelService } from './cancel/order-cancel.service';
import { Order } from './entities/order.entity';
import { OrderFulfillmentComplaintsService } from './fulfillment/order-fulfillment-complaints.service';
import { OffPlatformPaymentService } from './payment/off-platform-payment.service';

const base = {
  id: 'o1',
  code: 'ORD-1',
  buyerId: 'buyer',
  shopId: 'shop',
  status: OrderStatus.PENDING,
  total: '1234.50',
  currency: 'TWD',
  paymentMethod: PaymentMethod.OFF_PLATFORM,
  paymentProofUrl: null as string | null,
  paymentFirstProofAt: null as Date | null,
  paymentProofPurgedAt: null as Date | null,
  paymentProofHistory: [],
  paymentRejectedReason: null,
  paymentRejectCount: 0,
  paymentEscalatedAt: null,
  fulfillmentEscalatedAt: null as Date | null,
  cancelReason: null as string | null,
};

function cancelSetup(over: Record<string, unknown> = {}) {
  const db = new FakeLockDb();
  db.seed(Order, { ...base, ...over });
  const staffRoles = new Set<UserRole>([UserRole.CS, UserRole.ADMIN, UserRole.SUPER_ADMIN]);
  const access = {
    requirePermission: jest.fn(),
    requireReviewScope: jest.fn(),
    hideFromStrangers: jest.fn(),
    assertResourceAccess: jest.fn(async () => undefined),
    assertStaffShopConfinement: jest.fn().mockResolvedValue(undefined),
    resolveStaffListShopId: jest.fn().mockResolvedValue(null),
    hasReviewScope: jest.fn((roles: UserRole[]) => roles.some((r) => staffRoles.has(r))),
  };
  const stock = { release: jest.fn() };
  const orderNotify = { dispatch: jest.fn() };
  const mail = { send: jest.fn() };
  const audit = { info: jest.fn(), error: jest.fn() };
  const orderRepo = {
    findById: jest.fn((id: string) => db.read(Order, id)),
    save: jest.fn(async (o: Order, m: { save: (e: unknown, r: unknown) => Promise<unknown> }) => m.save(Order, o)),
  };
  const service = new OrderCancelService(
    db as never,
    orderRepo as never,
    { findByOrderId: jest.fn(async () => [{ variantId: 'v', warehouseId: 'w', quantity: 1 }]) } as never,
    { insert: jest.fn() } as never,
    stock as never,
    { toDetailView: jest.fn(async (o) => o) } as never,
    access as never,
    { findById: jest.fn(async () => ({ email: 'b@x.io' })) } as never,
    orderNotify as never,
    mail as never,
    audit as never,
    refundCaseRecorderStub() as never,
  );
  return { db, service, stock, orderNotify, audit };
}

describe('M9: who can cancel in which status', () => {
  const actors = {
    buyer: (s: ReturnType<typeof cancelSetup>) =>
      s.service.cancelAsActor('buyer', [UserRole.BUYER], 'o1', 'changed mind'),
    seller: (s: ReturnType<typeof cancelSetup>) =>
      s.service.cancelAsActor('seller', [UserRole.SELLER], 'o1', 'out of stock'),
    cs: (s: ReturnType<typeof cancelSetup>) =>
      s.service.cancelAsActor('cs', [UserRole.CS], 'o1', 'support decision'),
    admin: (s: ReturnType<typeof cancelSetup>) =>
      s.service.cancelAsAdmin('admin', [UserRole.ADMIN], 'o1', 'admin decision'),
  } as const;
  const S = OrderStatus;
  // true = allowed
  const table: Array<[keyof typeof actors, OrderStatus, boolean]> = [
    ['buyer', S.PENDING, true], ['buyer', S.PAID, false], ['buyer', S.CONFIRMED, false],
    ['buyer', S.PACKED, false], ['buyer', S.SHIPPED, false],
    ['seller', S.PENDING, true], ['seller', S.PAID, false], ['seller', S.CONFIRMED, false],
    ['seller', S.PACKED, false], ['seller', S.SHIPPED, false],
    ['cs', S.PENDING, true], ['cs', S.PAID, true], ['cs', S.CONFIRMED, true],
    ['cs', S.PACKED, true], ['cs', S.SHIPPED, false],
    ['admin', S.PENDING, true], ['admin', S.PAID, true], ['admin', S.CONFIRMED, true],
    ['admin', S.PACKED, true], ['admin', S.SHIPPED, false],
  ];

  it.each(table)('%s cancelling a %s order -> allowed=%s', async (who, status, allowed) => {
    const s = cancelSetup({ status });
    const run = actors[who](s);
    if (allowed) {
      await run;
      expect(s.db.get<{ status: string }>(Order, 'o1').status).toBe('CANCELLED');
      expect(s.stock.release).toHaveBeenCalled();
    } else {
      await expect(run).rejects.toBeInstanceOf(OrderNotCancellableException);
      expect(s.db.get<{ status: string }>(Order, 'o1').status).toBe(status);
      expect(s.stock.release).not.toHaveBeenCalled();
      expect(s.db.inserted).toHaveLength(0);
    }
  });

  it('a blank reason is rejected', async () => {
    const s = cancelSetup({ status: OrderStatus.PAID });
    await expect(
      s.service.cancelAsAdmin('admin', [UserRole.ADMIN], 'o1', '   '),
    ).rejects.toThrow('reason');
  });

  it.each([OrderStatus.PAID, OrderStatus.CONFIRMED, OrderStatus.PACKED])(
    'staff cancel of %s writes exactly one OPEN obligation for the order total, audits and notifies the buyer',
    async (status) => {
      const s = cancelSetup({ status });
      await s.service.cancelAsAdmin('admin', [UserRole.ADMIN], 'o1', 'seller unreachable');
      expect(s.db.inserted).toHaveLength(1);
      expect(s.db.inserted[0].entity).toBe('OrderRefundObligation');
      expect(s.db.inserted[0].row).toMatchObject({
        orderId: 'o1',
        amount: '1234.50',
        currency: 'TWD',
        reason: 'seller unreachable',
        createdBy: 'admin',
      });
      expect(s.audit.info).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'order.refund_obligation.open' }),
      );
      expect(s.orderNotify.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({
            buyerId: 'buyer',
            body: expect.stringContaining('1234 TWD'),
          }),
        }),
      );
    },
  );

  it('cancelling a PENDING order writes no obligation', async () => {
    const s = cancelSetup();
    await s.service.cancelAsAdmin('admin', [UserRole.ADMIN], 'o1', 'duplicate order');
    expect(s.db.inserted).toHaveLength(0);
  });

  it('two concurrent staff cancels of a PAID order write one obligation', async () => {
    const s = cancelSetup({ status: OrderStatus.PAID });
    const r = await Promise.allSettled([
      s.service.cancelAsAdmin('a1', [UserRole.ADMIN], 'o1', 'first'),
      s.service.cancelAsAdmin('a2', [UserRole.ADMIN], 'o1', 'second'),
    ]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(s.db.inserted).toHaveLength(1);
    expect(s.stock.release).toHaveBeenCalledTimes(1);
  });
});

describe('M10/M11: no stale overwrite of a newer status', () => {
  function paySetup(over: Record<string, unknown> = {}) {
    const cancel = cancelSetup(over);
    const paymentHistory = { insert: jest.fn() };
    const accessHook: { run: (() => Promise<unknown>) | null } = { run: null };
    const { db } = cancel;
    const proofImages = {
      upload: jest.fn(async () => {
        await new Promise((r) => setTimeout(r, 5)); // slow sharp/S3
        return 'https://cdn/new.webp';
      }),
      tryDeleteByUrl: jest.fn(async () => true),
    };
    const proofFiles = {
      record: jest.fn(async () => undefined),
      reclassifyPaymentToHistory: jest.fn(async () => undefined),
    };
    const orderNotify = { dispatch: jest.fn(), toShopOwner: jest.fn(), toUser: jest.fn() };
    const payment = new OffPlatformPaymentService(
      db as never,
      { findById: jest.fn((id: string) => db.read(Order, id)) } as never,
      { findByOrderId: jest.fn(async () => []) } as never,
      paymentHistory as never,
      proofImages as never,
      proofFiles as never,
      {
        // hook runs between the unlocked snapshot read and the locked write
        hideFromStrangers: jest.fn(),
        assertResourceAccess: jest.fn(async () => accessHook.run?.()),
        requireAllScope: jest.fn(),
      } as never,
      orderNotify as never,
      { info: jest.fn(), error: jest.fn() } as never,
    );
    return { ...cancel, payment, proofImages, proofFiles, paymentHistory, accessHook };
  }
  const file = { buffer: Buffer.from('x') } as Express.Multer.File;

  it('proof upload that loses the race to the cron cancel does not resurrect the order', async () => {
    const s = paySetup();
    const upload = s.payment.uploadPaymentProof('buyer', 'o1', file);
    // cron cancel commits while the upload is still processing the image
    expect(await s.service.cancelExpiredPending('o1', 'Auto-cancelled')).toBe(true);
    await expect(upload).rejects.toBeInstanceOf(OrderPaymentNotPendingException);
    const row = s.db.get<{ status: string; paymentProofUrl: string | null }>(Order, 'o1');
    expect(row.status).toBe('CANCELLED');
    expect(row.paymentProofUrl).toBeNull();
    expect(s.proofImages.tryDeleteByUrl).toHaveBeenCalledWith('https://cdn/new.webp');
    expect(s.proofFiles.record).not.toHaveBeenCalled();
  });

  it('cron cancel that loses the race to the upload leaves the order PENDING with its bill', async () => {
    const s = paySetup();
    // candidate list was read before the bill existed; bill commits, then cron locks
    await s.payment.uploadPaymentProof('buyer', 'o1', file);
    expect(await s.service.cancelExpiredPending('o1', 'Auto-cancelled')).toBe(false);
    const row = s.db.get<{ status: string }>(Order, 'o1');
    expect(row.status).toBe('PENDING');
    expect(s.stock.release).not.toHaveBeenCalled();
  });

  it('simultaneous upload and cron cancel end in one consistent state', async () => {
    for (let i = 0; i < 5; i++) {
      const s = paySetup();
      s.proofImages.upload.mockImplementation(async () => 'https://cdn/new.webp');
      const [up, cancelled] = await Promise.all([
        s.payment.uploadPaymentProof('buyer', 'o1', file).then(() => true, () => false),
        s.service.cancelExpiredPending('o1', 'Auto-cancelled'),
      ]);
      const row = s.db.get<{ status: string; paymentProofUrl: string | null }>(Order, 'o1');
      // exactly one wins; a cancelled order never keeps a bill and vice versa
      expect(up).not.toBe(cancelled);
      if (cancelled) expect(row).toMatchObject({ status: 'CANCELLED', paymentProofUrl: null });
      else expect(row).toMatchObject({ status: 'PENDING', paymentProofUrl: 'https://cdn/new.webp' });
    }
  });

  it('seller reject does not overwrite a concurrent cancel with the stale PENDING entity', async () => {
    const s = paySetup({ paymentProofUrl: 'https://cdn/p.webp' });
    const seller = { id: 'seller', roles: [UserRole.SELLER] } as never;
    const reject = s.payment.sellerRejectPaid(seller, 'o1', 'amount mismatch');
    await s.service.cancelAsAdmin('admin', [UserRole.ADMIN], 'o1', 'cancelled by staff');
    await reject.catch(() => undefined);
    expect(s.db.get<{ status: string }>(Order, 'o1').status).toBe('CANCELLED');
  });

  it('escalateStaleProof with a stale entity is a no-op once the order is CANCELLED', async () => {
    const s = paySetup({ status: OrderStatus.CANCELLED, paymentProofUrl: 'https://cdn/p.webp' });
    const stale = { ...base, status: OrderStatus.PENDING, paymentProofUrl: 'https://cdn/p.webp' } as never;
    await s.payment.escalateStaleProof(stale);
    expect(s.db.get<{ paymentEscalatedAt: unknown }>(Order, 'o1').paymentEscalatedAt).toBeNull();
  });

  it('escalatePaidNoShip with a stale entity does not touch a SHIPPED / already escalated order', async () => {
    const db = new FakeLockDb();
    db.seed(Order, { ...base, status: OrderStatus.SHIPPED });
    const svc = new OrderFulfillmentComplaintsService(
      {} as never,
      { manager: db } as never,
      {} as never,
      {} as never,
      { dispatch: jest.fn() } as never,
      { info: jest.fn() } as never,
    );
    const out = await svc.escalatePaidNoShip({ ...base, status: OrderStatus.PAID } as never);
    expect(out.fulfillmentEscalatedAt).toBeNull();
    expect(db.get<{ fulfillmentEscalatedAt: unknown }>(Order, 'o1').fulfillmentEscalatedAt).toBeNull();
  });

  it('escalatePaidNoShip escalates a PAID order exactly once under concurrency', async () => {
    const db = new FakeLockDb();
    db.seed(Order, { ...base, status: OrderStatus.PAID });
    const dispatch = jest.fn();
    const svc = new OrderFulfillmentComplaintsService(
      {} as never,
      { manager: db } as never,
      {} as never,
      {} as never,
      { dispatch } as never,
      { info: jest.fn() } as never,
    );
    await Promise.all([
      svc.escalatePaidNoShip({ ...base, status: OrderStatus.PAID } as never),
      svc.escalatePaidNoShip({ ...base, status: OrderStatus.PAID } as never),
    ]);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
  describe('round 2: survivors OP03/OP04/OP05, OC04-OC07', () => {
    const sellerUser = { id: 'seller', roles: [UserRole.SELLER] } as never;
    const billed = { paymentProofUrl: 'https://cdn/p.webp' };

    it('OP03: sellerConfirmPaid with a stale PENDING snapshot cannot mark a CANCELLED order PAID', async () => {
      const s = paySetup(billed);
      s.accessHook.run = () =>
        s.service.cancelAsAdmin('admin', [UserRole.ADMIN], 'o1', 'cancelled meanwhile');
      await expect(s.payment.sellerConfirmPaid(sellerUser, 'o1')).rejects.toBeInstanceOf(
        OrderPaymentNotPendingException,
      );
      expect(s.db.get<{ status: string }>(Order, 'o1').status).toBe('CANCELLED');
      expect(s.paymentHistory.insert).not.toHaveBeenCalled();
    });

    it('OP03b: adminForcePaid with a stale snapshot likewise', async () => {
      const s = paySetup(billed);
      const admin = { id: 'a', roles: [UserRole.ADMIN] } as never;
      // force-paid has no access hook: cancel right after its unlocked read via the repo
      const find = jest.spyOn(s.db, 'read');
      find.mockImplementationOnce(async (e, id) => {
        const row = await FakeLockDb.prototype.read.call(s.db, e, id);
        await s.service.cancelAsAdmin('admin', [UserRole.ADMIN], 'o1', 'cancelled meanwhile');
        return row;
      });
      await expect(s.payment.adminForcePaid(admin, 'o1')).rejects.toBeInstanceOf(
        OrderPaymentNotPendingException,
      );
      expect(s.db.get<{ status: string }>(Order, 'o1').status).toBe('CANCELLED');
    });

    it('OP04: confirm-paid vs cancel in flight: a confirmed order is always followed by its refund obligation', async () => {
      for (let i = 0; i < 6; i++) {
        const s = paySetup(billed);
        const results = await Promise.allSettled([
          s.payment.sellerConfirmPaid(sellerUser, 'o1'),
          s.service.cancelAsAdmin('admin', [UserRole.ADMIN], 'o1', 'staff cancel'),
        ]);
        const confirmWon = results[0].status === 'fulfilled';
        expect(s.db.get<{ status: string }>(Order, 'o1').status).toBe('CANCELLED');
        // paid then cancelled => exactly one obligation; cancelled first => none
        expect(s.db.inserted).toHaveLength(confirmWon ? 1 : 0);
      }
    });

    it('OP05: escalateStaleProof vs cancel in flight never resurrects the cancelled order (any interleaving)', async () => {
      for (let k = 0; k <= 16; k++) {
        const s = paySetup(billed);
        const stale = { ...base, ...billed, status: OrderStatus.PENDING } as never;
        const escalate = async () => {
          for (let i = 0; i < k; i++) await new Promise((r) => setImmediate(r));
          return s.payment.escalateStaleProof(stale);
        };
        await Promise.allSettled([
          escalate(),
          s.service.cancelAsAdmin('admin', [UserRole.ADMIN], 'o1', 'staff cancel'),
        ]);
        expect(s.db.get<{ status: string }>(Order, 'o1').status).toBe('CANCELLED');
      }
    });

    it.each([
      ['OC04 paymentProofUrl', { paymentProofUrl: 'https://cdn/p.webp' }],
      ['OC05 paymentFirstProofAt', { paymentFirstProofAt: new Date() }],
      ['OC06 paymentProofPurgedAt', { paymentProofPurgedAt: new Date() }],
    ])('%s blocks the 72h auto-cancel', async (_n, indicator) => {
      const s = cancelSetup(indicator);
      expect(await s.service.cancelExpiredPending('o1', 'Auto-cancelled')).toBe(false);
      expect(s.db.get<{ status: string }>(Order, 'o1').status).toBe('PENDING');
      expect(s.stock.release).not.toHaveBeenCalled();
    });

    it.each([OrderStatus.PAID, OrderStatus.CANCELLED, OrderStatus.CONFIRMED])(
      'OC07: a candidate whose status changed to %s before the lock is refused',
      async (status) => {
        const s = cancelSetup({ status });
        expect(await s.service.cancelExpiredPending('o1', 'Auto-cancelled')).toBe(false);
        expect(s.db.get<{ status: string }>(Order, 'o1').status).toBe(status);
        expect(s.stock.release).not.toHaveBeenCalled();
        expect(s.db.inserted).toHaveLength(0);
      },
    );

    it('OP08: buyer dispute after the rejection reason was cleared by a re-upload is refused under lock', async () => {
      const s = paySetup({ ...billed, paymentRejectedReason: 'blurry' });
      s.accessHook.run = null;
      const find = jest.spyOn(s.db, 'read');
      find.mockImplementationOnce(async (e, id) => {
        const row = await FakeLockDb.prototype.read.call(s.db, e, id);
        // re-upload clears the rejection between the snapshot and the lock
        s.db.seed(Order, { ...s.db.get<Record<string, unknown>>(Order, 'o1'), id: 'o1', paymentRejectedReason: null } as never);
        return row;
      });
      await expect(
        s.payment.buyerDisputePayment('buyer', 'o1', 'I did pay'),
      ).rejects.toThrow(/dispute only after/);
      expect(s.db.get<{ paymentDisputeReason?: unknown }>(Order, 'o1').paymentDisputeReason ?? null).toBeNull();
    });

    it('OP09: seller reject after the order was escalated meanwhile is refused under lock', async () => {
      const s = paySetup(billed);
      s.accessHook.run = async () => {
        s.db.seed(Order, { ...s.db.get<Record<string, unknown>>(Order, 'o1'), id: 'o1', paymentEscalatedAt: new Date() } as never);
      };
      await expect(
        s.payment.sellerRejectPaid(sellerUser, 'o1', 'mismatch'),
      ).rejects.toBeInstanceOf(ForbiddenActionException);
      expect(s.db.get<{ paymentRejectedReason: unknown }>(Order, 'o1').paymentRejectedReason).toBeNull();
    });
  });
});

