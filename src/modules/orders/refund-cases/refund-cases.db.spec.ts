import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { PaymentMethod } from '../../../common/constants/payment-method';
import { RmaStatus } from '../../../common/constants/rma-status';
import { UserRole } from '../../../common/constants/user-role';
import {
  dropScratchDb,
  openScratchDb,
} from '../../../common/testing/scratch-db';
import { RefundCases1724800000000 } from '../../../database/migrations/1724800000000-RefundCases';
import { AuditLog } from '../../../infra/logging/audit-log.entity';
import { AuditLogRepository } from '../../../infra/logging/audit-log.repository';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { Shop } from '../../shops/entities/shop.entity';
import { User } from '../../users/entities/user.entity';
import { Order } from '../entities/order.entity';
import { RmaRequest } from '../entities/rma-request.entity';
import { RefundCaseEvent } from './entities/refund-case-event.entity';
import { RefundCase } from './entities/refund-case.entity';
import {
  RefundCaseSource,
  RefundCaseStatus as S,
} from './refund-case.constants';
import { RefundCaseChange, RefundCaseRecorder } from './refund-case.recorder';
import { RefundCasesService } from './refund-cases.service';

/** C2-1 / C2-5 on real Postgres: workflow, role matrix, IDOR, concurrency, DB-level invariants. */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('refund cases (C2, real DB)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  let recorder: RefundCaseRecorder;
  let svc: RefundCasesService;
  let overdueDays: number | null = null;
  const audit = { info: jest.fn(), error: jest.fn(), warn: jest.fn() };
  const notify = {
    toShopOwner: jest.fn(),
    toUser: jest.fn(),
    dispatch: jest.fn(),
  };
  const rma = {
    markRefundSent: jest.fn(),
    confirmCompleted: jest.fn(),
    forceComplete: jest.fn(),
    staffShopLimit: jest.fn().mockResolvedValue(null), // N1: platform staff / admin: no shop limit
  };
  const NOW = new Date('2026-11-20T04:00:00.000Z');
  const U = (n: number) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  let seq = 0;

  const actor = (id: string, ...roles: UserRole[]) =>
    ({ id, roles }) as unknown as AuthUser;
  const BUYER = U(1);
  const OWNER = U(2);
  const SHOP = U(3);
  const OTHER_BUYER = U(4);
  const OTHER_OWNER = U(5);
  const OTHER_SHOP = U(6);
  const STAFF = U(7);
  const buyer = actor(BUYER, UserRole.BUYER);
  const seller = actor(OWNER, UserRole.SELLER);
  const otherBuyer = actor(OTHER_BUYER, UserRole.BUYER);
  const otherSeller = actor(OTHER_OWNER, UserRole.SELLER);
  const admin = actor(STAFF, UserRole.ADMIN);
  const superAdmin = actor(STAFF, UserRole.SUPER_ADMIN);
  const cs = actor(STAFF, UserRole.CS);
  const accountant = actor(STAFF, UserRole.ACCOUNTANT);

  beforeAll(async () => {
    ds = await openScratchDb('t_refund_cases', {
      entities: [
        User,
        Shop,
        Order,
        RmaRequest,
        RefundCase,
        RefundCaseEvent,
        AuditLog,
      ],
      synchronize: true,
    });
    const qr = ds.createQueryRunner();
    await qr.query('DROP TABLE IF EXISTS "refund_case_events"');
    await qr.query('DROP TABLE IF EXISTS "refund_cases"');
    const m = new RefundCases1724800000000();
    await m.up(qr);
    await m.up(qr); // idempotent
    await qr.release();
    const mk = (id: string, email: string, name: string) =>
      ds.query(
        `INSERT INTO users (id, email, password_hash, full_name, roles) VALUES ($1,$2,'x',$3,'BUYER')`,
        [id, email, name],
      );
    await mk(BUYER, 'buyer@example.com', 'Buyer One');
    await mk(OTHER_BUYER, 'other@example.com', 'Other Buyer');
    await mk(OWNER, 'owner@example.com', 'Owner');
    await mk(OTHER_OWNER, 'owner2@example.com', 'Owner Two');
    await mk(STAFF, 'staff@example.com', 'Staff');
    for (const [id, owner, name, tax] of [
      [SHOP, OWNER, 'Shop One', '11111111'],
      [OTHER_SHOP, OTHER_OWNER, 'Shop Two', '22222222'],
    ]) {
      await ds.query(
        `INSERT INTO shops (id, owner_id, name, tax_id, country_code, document_url) VALUES ($1,$2,$3,$4,'TW','u')`,
        [id, owner, name, tax],
      );
    }
    recorder = new RefundCaseRecorder(audit as never, notify as never);
    recorder.now = () => NOW;
    svc = new RefundCasesService(
      ds,
      recorder,
      rma as never,
      { get: async () => overdueDays } as never,
    );
    svc.now = () => NOW;
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_refund_cases');
  });
  beforeEach(() => {
    jest.clearAllMocks();
    overdueDays = null;
  });

  async function newOrder(over: Record<string, unknown> = {}) {
    seq += 1;
    const id = U(1000 + seq);
    await ds.getRepository(Order).insert({
      regionCode: 'TW',
      id,
      code: `RC${seq}`,
      buyerId: BUYER,
      shopId: SHOP,
      status: 'CANCELLED',
      subtotal: '100.00',
      shippingFee: '5.00',
      total: '105.00',
      currency: 'TWD',
      paymentMethod: PaymentMethod.OFF_PLATFORM,
      shippingAddress: { fullName: 'a' },
      displayCurrency: 'USD',
      fxRate: '0.03340000',
      displayTotal: '3.51',
      ...over,
    } as never);
    return await ds.getRepository(Order).findOneByOrFail({ id });
  }

  /** a cancelled-paid-order case, created the way OrderCancelService does it */
  async function cancelCase(over: Record<string, unknown> = {}) {
    const order = await newOrder(over);
    const obligationId = U(50000 + seq);
    const changes = await ds.transaction((m) =>
      recorder.ensureForCancel(m, order, obligationId, STAFF),
    );
    await recorder.publish(changes);
    return { order, caseId: changes[0]?.caseId ?? null, changes };
  }

  const events = (id: string) =>
    ds.query(
      'SELECT * FROM refund_case_events WHERE case_id = $1 ORDER BY seq',
      [id],
    );
  const row = async (id: string) =>
    (await ds.query('SELECT * FROM refund_cases WHERE id = $1', [id]))[0];
  const kinds = async (id: string) =>
    (await events(id)).map((e: { kind: string }) => e.kind);
  const auditActions = () =>
    audit.info.mock.calls.map((c) => (c[0] as { action: string }).action);

  async function expectCode(
    p: Promise<unknown>,
    status: number,
    code?: string,
  ) {
    const err = (await p.then(
      () => null,
      (e: unknown) => e,
    )) as {
      getStatus?: () => number;
      getResponse?: () => { error?: { code?: string } };
    } | null;
    expect(err).not.toBeNull();
    expect(err!.getStatus?.()).toBe(status);
    if (code) expect(err!.getResponse?.().error?.code).toBe(code);
  }

  // ───────────────────────── creation ─────────────────────────
  describe('creation (C2-1)', () => {
    it('opens one OPEN case with exact cents, the locked-fx display amount, a CREATED event, an audit row and an owner notice', async () => {
      const { caseId, order } = await cancelCase();
      const c = await row(caseId!);
      expect(c).toMatchObject({
        order_id: order.id,
        source_type: 'CANCEL',
        shop_id: SHOP,
        buyer_id: BUYER,
        status: 'OPEN',
        amount_cents: '10500',
        currency: 'TWD',
        is_partial: false,
        display_currency: 'USD',
        display_amount_cents: '351',
        event_seq: 1,
      });
      expect(await kinds(caseId!)).toEqual(['CREATED']);
      expect(auditActions()).toEqual(['order.refund_case.open']);
      expect(notify.toShopOwner).toHaveBeenCalledTimes(1);
      expect(notify.toShopOwner.mock.calls[0][0]).toBe(SHOP);
      // the notice speaks the order's currency (3.51 USD at the locked rate, whole units), not the TWD ledger
      expect(notify.toShopOwner.mock.calls[0][2]).toContain('refund of 3 USD to the buyer');
      expect(notify.toShopOwner.mock.calls[0][2]).not.toContain('TWD');
      // the web renders its own text, so the figure also travels in meta
      expect(notify.toShopOwner.mock.calls[0][4]).toMatchObject({ refundAmount: '3 USD' });
    });

    it('the later notices keep the order currency; an order without a locked rate stays in TWD', async () => {
      const { caseId } = await cancelCase();
      await svc.markPaid(seller, caseId!, { note: 'sent' });
      await svc.dispute(buyer, caseId!, { note: 'nothing arrived' });
      expect(notify.dispatch.mock.calls[0][0].context.body).toContain('refund of 3 USD marked as transferred');
      expect(notify.dispatch.mock.calls[0][0].meta).toMatchObject({ refundAmount: '3 USD' });

      jest.clearAllMocks();
      await cancelCase({ displayCurrency: null, fxRate: null, displayTotal: null });
      expect(notify.toShopOwner.mock.calls[0][2]).toContain('refund of 105 TWD to the buyer');
    });

    it('is idempotent on the source and creates nothing for a MOCK order', async () => {
      const { order, caseId } = await cancelCase();
      const again = await ds.transaction((m) =>
        recorder.ensureForCancel(m, order, U(50000 + seq), STAFF),
      );
      expect(again).toEqual([]);
      expect(await kinds(caseId!)).toEqual(['CREATED']);
      const mock = await cancelCase({ paymentMethod: PaymentMethod.MOCK });
      expect(mock.caseId).toBeNull();
    });

    it('an RMA case carries the (partial) RMA amount and is flagged partial; a refund of the whole total is not', async () => {
      const order = await newOrder({ status: 'DELIVERED' });
      const partial = {
        id: U(60001),
        refundAmount: '40.00',
      } as unknown as RmaRequest;
      const full = {
        id: U(60002),
        refundAmount: '105.00',
      } as unknown as RmaRequest;
      const ch = await ds.transaction(async (m) => [
        ...(await recorder.ensureForRma(m, partial, order, STAFF)),
        ...(await recorder.ensureForRma(m, full, order, STAFF)),
      ]);
      expect(ch).toHaveLength(2);
      const [p, f] = await Promise.all(ch.map((c) => row(c.caseId)));
      expect(p).toMatchObject({
        source_type: 'RMA',
        amount_cents: '4000',
        is_partial: true,
        display_amount_cents: '134',
      }); // 40 x 0.0334 = 1.336
      expect(f).toMatchObject({
        amount_cents: '10500',
        is_partial: false,
        display_amount_cents: '351',
      });
      await recorder.publish(ch);
      expect(notify.toShopOwner).not.toHaveBeenCalled(); // the RMA workflow notifies its own parties
    });
  });

  // ───────────────────────── workflow ─────────────────────────
  describe('workflow', () => {
    it('OPEN -> SELLER_MARKED_PAID -> BUYER_CONFIRMED -> CLOSED; one event and one audit row per state change; repeats are no-ops', async () => {
      const { caseId } = await cancelCase();
      jest.clearAllMocks();
      const paid = await svc.markPaid(seller, caseId!, {
        note: 'sent by bank',
        reference: 'TXN-1',
      });
      expect(paid.data.status).toBe(S.SELLER_MARKED_PAID);
      expect(paid.data.sellerReference).toBe('TXN-1');
      expect(notify.toUser).toHaveBeenCalledTimes(1); // buyer told
      expect(notify.toUser.mock.calls[0][2]).toContain('refund of 3 USD as transferred');
      expect(notify.toUser.mock.calls[0][4]).toMatchObject({ refundAmount: '3 USD' });
      await svc.markPaid(seller, caseId!, { note: 'again' }); // repeat: no-op
      const done = await svc.confirm(buyer, caseId!, {});
      expect(done.data.status).toBe(S.CLOSED);
      expect(done.data.closedAt).not.toBeNull();
      expect(done.data.buyerConfirmedAt).not.toBeNull();
      await svc.confirm(buyer, caseId!, {}); // repeat on a closed case the buyer confirmed
      expect(await kinds(caseId!)).toEqual([
        'CREATED',
        'SELLER_MARK_PAID',
        'BUYER_CONFIRM',
        'AUTO_CLOSE',
      ]);
      const ev = await events(caseId!);
      expect(ev.map((e: { seq: number }) => e.seq)).toEqual([1, 2, 3, 4]);
      // each event starts where the previous one ended
      expect(
        ev.map((e: { from_status: string | null; to_status: string }) => [
          e.from_status,
          e.to_status,
        ]),
      ).toEqual([
        [null, 'OPEN'],
        ['OPEN', 'SELLER_MARKED_PAID'],
        ['SELLER_MARKED_PAID', 'BUYER_CONFIRMED'],
        ['BUYER_CONFIRMED', 'CLOSED'],
      ]);
      expect(ev[1]).toMatchObject({
        actor_id: OWNER,
        actor_role: 'SELLER',
        reference: 'TXN-1',
        note: 'sent by bank',
      });
      expect(ev[2]).toMatchObject({ actor_id: BUYER, actor_role: 'BUYER' });
      expect(ev[3]).toMatchObject({ actor_id: null, actor_role: 'SYSTEM' });
      expect(auditActions()).toEqual([
        'order.refund_case.seller_mark_paid',
        'order.refund_case.buyer_confirm',
        'order.refund_case.auto_close',
      ]);
      expect((await row(caseId!)).event_seq).toBe(4);
    });

    it('dispute: marked paid -> BUYER_DISPUTED (admins notified) -> marked paid again -> confirmed', async () => {
      const { caseId } = await cancelCase();
      await svc.markPaid(seller, caseId!, {});
      jest.clearAllMocks();
      const d = await svc.dispute(buyer, caseId!, { note: 'nothing arrived' });
      expect(d.data.status).toBe(S.BUYER_DISPUTED);
      expect(d.data.disputedAt).not.toBeNull();
      expect(notify.dispatch).toHaveBeenCalledTimes(1);
      expect(notify.dispatch.mock.calls[0][0].type).toBe(
        'REFUND_CASE_DISPUTED',
      );
      await svc.dispute(buyer, caseId!, { note: 'nothing arrived' }); // repeat
      await svc.markPaid(seller, caseId!, { reference: 'TXN-2' });
      await svc.confirm(buyer, caseId!, {});
      expect(await kinds(caseId!)).toEqual([
        'CREATED',
        'SELLER_MARK_PAID',
        'BUYER_DISPUTE',
        'SELLER_MARK_PAID',
        'BUYER_CONFIRM',
        'AUTO_CLOSE',
      ]);
      expect((await row(caseId!)).status).toBe('CLOSED');
    });

    it('a dispute needs a note; text limits hold', async () => {
      const { caseId } = await cancelCase();
      await svc.markPaid(seller, caseId!, {});
      await expectCode(
        svc.dispute(buyer, caseId!, { note: '  ' }),
        400,
        'REFUND_CASE_INVALID',
      );
      await expectCode(
        svc.markPaid(seller, caseId!, { reference: 'x'.repeat(121) }),
        400,
        'REFUND_CASE_INVALID',
      );
    });
  });

  // ───────────────────────── INV-R2 ─────────────────────────
  describe('INV-R2 illegal transitions', () => {
    it('are rejected with 409 REFUND_CASE_INVALID_TRANSITION and write nothing (no skipping, CLOSED is terminal)', async () => {
      const { caseId } = await cancelCase();
      // OPEN: cannot confirm or dispute
      await expectCode(
        svc.confirm(buyer, caseId!, {}),
        409,
        'REFUND_CASE_INVALID_TRANSITION',
      );
      await expectCode(
        svc.dispute(buyer, caseId!, { note: 'nope' }),
        409,
        'REFUND_CASE_INVALID_TRANSITION',
      );
      expect(await kinds(caseId!)).toEqual(['CREATED']);
      await svc.markPaid(seller, caseId!, {});
      await svc.confirm(buyer, caseId!, {});
      // CLOSED: nothing but an override
      await expectCode(
        svc.markPaid(seller, caseId!, {}),
        409,
        'REFUND_CASE_INVALID_TRANSITION',
      );
      await expectCode(
        svc.dispute(buyer, caseId!, { note: 'late' }),
        409,
        'REFUND_CASE_INVALID_TRANSITION',
      );
      expect(await kinds(caseId!)).toHaveLength(4);
    });

    it('a case closed by an override is not "confirmed by the buyer": the buyer confirm is refused', async () => {
      const { caseId } = await cancelCase();
      await svc.override(admin, caseId!, {
        toStatus: S.CLOSED,
        reason: 'settled by phone',
      });
      await expectCode(
        svc.confirm(buyer, caseId!, {}),
        409,
        'REFUND_CASE_INVALID_TRANSITION',
      );
    });
  });

  // ───────────────────────── INV-R3 + INV-R7 IDOR ─────────────────────────
  describe('INV-R3 actor matrix and INV-R7 IDOR', () => {
    type Who = [string, AuthUser, 'ok' | 403 | 404];
    const actorsFor = (
      action: 'mark' | 'confirm' | 'dispute' | 'override',
    ): Who[] => {
      const staffDenied: 403 | 404 = 403;
      switch (action) {
        case 'mark':
          return [
            ['own seller', seller, 'ok'],
            ['buyer of the case', buyer, 403],
            ['other seller', otherSeller, 404],
            ['other buyer', otherBuyer, 404],
            ['admin', admin, 404],
            ['super admin', superAdmin, 404],
            ['cs', cs, 404],
            ['accountant', accountant, 404],
          ];
        case 'confirm':
        case 'dispute':
          return [
            ['own buyer', buyer, 'ok'],
            ['seller of the shop', seller, 403],
            ['other buyer', otherBuyer, 404],
            ['other seller', otherSeller, 404],
            ['admin', admin, 404],
            ['super admin', superAdmin, 404],
            ['cs', cs, 404],
            ['accountant', accountant, 404],
          ];
        default:
          return [
            ['admin', admin, 'ok'],
            ['super admin', superAdmin, 'ok'],
            ['cs', cs, staffDenied],
            ['accountant', accountant, staffDenied],
            ['seller', seller, staffDenied],
            ['buyer', buyer, staffDenied],
            ['warehouse', actor(STAFF, UserRole.WAREHOUSE), staffDenied],
          ];
      }
    };
    const attempt = (action: string, who: AuthUser, id: string) => {
      switch (action) {
        case 'mark':
          return svc.markPaid(who, id, {});
        case 'confirm':
          return svc.confirm(who, id, {});
        case 'dispute':
          return svc.dispute(who, id, { note: 'not here' });
        default:
          return svc.override(who, id, {
            toStatus: S.OPEN,
            reason: 'matrix test',
          });
      }
    };

    it.each(['mark', 'confirm', 'dispute', 'override'] as const)(
      '%s: only the right actor moves the case, everyone else is refused and nothing is written',
      async (action) => {
        for (const [label, who, expected] of actorsFor(action)) {
          const { caseId } = await cancelCase();
          if (action === 'confirm' || action === 'dispute')
            await svc.markPaid(seller, caseId!, {});
          if (action === 'override') await svc.markPaid(seller, caseId!, {}); // so that moving to OPEN is a real change
          const before = (await events(caseId!)).length;
          if (expected === 'ok') {
            await attempt(action, who, caseId!);
            expect({ label, n: (await events(caseId!)).length }).toEqual({
              label,
              n: before + (action === 'confirm' ? 2 : 1),
            });
          } else {
            await expectCode(attempt(action, who, caseId!), expected);
            expect({ label, n: (await events(caseId!)).length }).toEqual({
              label,
              n: before,
            });
          }
        }
      },
    );

    it('a buyer / seller reads only their own cases (list and detail); a foreign id is a 404, not a 403', async () => {
      const mine = (await cancelCase()).caseId!;
      const theirs = (
        await cancelCase({ buyerId: OTHER_BUYER, shopId: OTHER_SHOP })
      ).caseId!;
      const myList = await svc.listOwn(buyer, 'buyer', {
        page: 1,
        pageSize: 100,
      });
      const ids = myList.data.items.map((i) => i.id);
      expect(ids).toContain(mine);
      expect(ids).not.toContain(theirs);
      const sellerList = await svc.listOwn(seller, 'seller', {
        page: 1,
        pageSize: 100,
      });
      expect(sellerList.data.items.map((i) => i.id)).toContain(mine);
      expect(sellerList.data.items.map((i) => i.id)).not.toContain(theirs);
      await expectCode(svc.getOwn(buyer, theirs), 404, 'REFUND_CASE_NOT_FOUND');
      await expectCode(
        svc.getOwn(seller, theirs),
        404,
        'REFUND_CASE_NOT_FOUND',
      );
      await expectCode(
        svc.getOwn(otherBuyer, mine),
        404,
        'REFUND_CASE_NOT_FOUND',
      );
      await expectCode(
        svc.getOwn(buyer, U(999999)),
        404,
        'REFUND_CASE_NOT_FOUND',
      ); // same answer as a missing case
    });

    it('INV-R7 views: the buyer view has no buyer block, no actor ids; the seller view has the buyer name/email; no bank data anywhere', async () => {
      const { caseId } = await cancelCase();
      await svc.markPaid(seller, caseId!, { note: 'n' });
      const b = (await svc.getOwn(buyer, caseId!)).data as Record<
        string,
        unknown
      >;
      const s = (await svc.getOwn(seller, caseId!)).data as Record<
        string,
        unknown
      >;
      const st = (await svc.getAdmin(caseId!, [UserRole.ADMIN], 'spec-actor')).data as Record<string, unknown>;
      expect(b.buyer).toBeUndefined();
      expect(JSON.stringify(b)).not.toMatch(
        /actorId|actorEmail|owner@example|staff@example/,
      );
      expect(s.buyer).toEqual({
        id: BUYER,
        name: 'Buyer One',
        email: 'buyer@example.com',
      });
      expect(st.events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            actorId: OWNER,
            actorEmail: 'owner@example.com',
          }),
        ]),
      );
      for (const v of [b, s, st])
        expect(JSON.stringify(v)).not.toMatch(
          /bank|account_?number|password|passwordHash/i,
        );
    });
  });

  // ───────────────────────── override ─────────────────────────
  describe('ADMIN_OVERRIDE', () => {
    it('needs a reason; any status to any other status; records on-behalf-of; terminal states can be reopened by an override only', async () => {
      const { caseId } = await cancelCase();
      await expectCode(
        svc.override(admin, caseId!, {
          toStatus: S.SELLER_MARKED_PAID,
          reason: ' ',
        }),
        400,
        'REFUND_CASE_INVALID',
      );
      const a = await svc.override(admin, caseId!, {
        toStatus: S.SELLER_MARKED_PAID,
        reason: 'seller phoned, paid in cash',
      });
      expect(a.data.status).toBe(S.SELLER_MARKED_PAID);
      const b = await svc.override(superAdmin, caseId!, {
        toStatus: S.BUYER_CONFIRMED,
        reason: 'buyer confirmed in chat',
      });
      expect(b.data.status).toBe(S.CLOSED); // confirmation always closes
      const c = await svc.override(admin, caseId!, {
        toStatus: S.OPEN,
        reason: 'closed by mistake',
      });
      expect(c.data.status).toBe(S.OPEN);
      expect(c.data.closedAt).toBeNull();
      expect(await kinds(caseId!)).toEqual([
        'CREATED',
        'ADMIN_OVERRIDE',
        'ADMIN_OVERRIDE',
        'AUTO_CLOSE',
        'ADMIN_OVERRIDE',
      ]);
      const ev = await events(caseId!);
      expect(ev[1]).toMatchObject({
        actor_role: 'ADMIN',
        on_behalf_of: 'SELLER',
        note: 'seller phoned, paid in cash',
      });
      expect(ev[2]).toMatchObject({
        actor_role: 'SUPER_ADMIN',
        on_behalf_of: 'BUYER',
      });
      expect(ev[4]).toMatchObject({
        on_behalf_of: null,
        from_status: 'CLOSED',
        to_status: 'OPEN',
      });
      // the override itself is audited with the reason
      expect(
        audit.info.mock.calls.filter(
          (c) =>
            (c[0] as { action: string }).action ===
            'order.refund_case.admin_override',
        ),
      ).toHaveLength(3);
      expect(audit.info).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'order.refund_case.admin_override',
          reason: 'closed by mistake',
          actorId: STAFF,
        }),
      );
    });

    it('overriding to the status the case already has is a no-op', async () => {
      const { caseId } = await cancelCase();
      await svc.override(admin, caseId!, { toStatus: S.OPEN, reason: 'same' });
      expect(await kinds(caseId!)).toEqual(['CREATED']);
    });
  });

  // ───────────────────────── INV-R4 ─────────────────────────
  describe('INV-R4 concurrency: one transition wins, the chain stays consistent', () => {
    const chainOk = async (id: string) => {
      const ev = await events(id);
      let prev: string | null = null;
      ev.forEach(
        (
          e: { seq: number; from_status: string | null; to_status: string },
          i: number,
        ) => {
          expect(e.seq).toBe(i + 1);
          expect(e.from_status).toBe(prev);
          prev = e.to_status;
        },
      );
      expect((await row(id)).status).toBe(prev);
      expect((await row(id)).event_seq).toBe(ev.length);
    };

    it('12 concurrent seller mark-paid calls write exactly one SELLER_MARK_PAID event', async () => {
      const { caseId } = await cancelCase();
      const res = await Promise.allSettled(
        Array.from({ length: 12 }, () => svc.markPaid(seller, caseId!, {})),
      );
      expect(res.every((r) => r.status === 'fulfilled')).toBe(true);
      expect(
        (await kinds(caseId!)).filter((k: string) => k === 'SELLER_MARK_PAID'),
      ).toHaveLength(1);
      await chainOk(caseId!);
    });

    it('confirm vs dispute at once: a failure is only a 409, the buyer ends CLOSED (confirm first) or DISPUTED then CLOSED (dispute, then confirm), the chain is consistent', async () => {
      for (let i = 0; i < 6; i += 1) {
        const { caseId } = await cancelCase();
        await svc.markPaid(seller, caseId!, {});
        const rs = await Promise.allSettled([
          svc.confirm(buyer, caseId!, {}),
          svc.dispute(buyer, caseId!, { note: 'race' }),
        ]);
        for (const r of rs) {
          if (r.status === 'rejected') {
            expect((r.reason as { getStatus: () => number }).getStatus()).toBe(
              409,
            );
          }
        }
        expect(rs.some((r) => r.status === 'fulfilled')).toBe(true);
        const ks = await kinds(caseId!);
        // dispute followed by the confirm that the retry-free race happened to order after it, or the confirm alone
        expect(['CLOSED', 'BUYER_DISPUTED']).toContain(
          (await row(caseId!)).status,
        );
        expect(
          ks.filter((k: string) => k === 'BUYER_CONFIRM').length,
        ).toBeLessThanOrEqual(1);
        await chainOk(caseId!);
      }
    });

    it('concurrent override and buyer confirm never produce an inconsistent chain', async () => {
      for (let i = 0; i < 6; i += 1) {
        const { caseId } = await cancelCase();
        await svc.markPaid(seller, caseId!, {});
        await Promise.allSettled([
          svc.confirm(buyer, caseId!, {}),
          svc.override(admin, caseId!, {
            toStatus: S.BUYER_DISPUTED,
            reason: 'race with the buyer',
          }),
          svc.override(superAdmin, caseId!, {
            toStatus: S.OPEN,
            reason: 'race with the buyer',
          }),
        ]);
        await chainOk(caseId!);
      }
    });
  });

  // ───────────────────────── INV-R1 at the database ─────────────────────────
  describe('INV-R1 / database guards', () => {
    it('events are append-only: UPDATE, DELETE and TRUNCATE are rejected', async () => {
      const { caseId } = await cancelCase();
      await expect(
        ds.query(
          `UPDATE refund_case_events SET note = 'x' WHERE case_id = $1`,
          [caseId],
        ),
      ).rejects.toThrow(/append-only/);
      await expect(
        ds.query(`DELETE FROM refund_case_events WHERE case_id = $1`, [caseId]),
      ).rejects.toThrow(/append-only/);
      await expect(ds.query('TRUNCATE refund_case_events')).rejects.toThrow(
        /append-only|TRUNCATE/,
      );
      await expect(ds.query('TRUNCATE refund_cases CASCADE')).rejects.toThrow(
        /append-only|TRUNCATE/,
      );
    });

    it('a case cannot be deleted and its identity / amount columns cannot change', async () => {
      const { caseId } = await cancelCase();
      await expect(
        ds.query(`DELETE FROM refund_cases WHERE id = $1`, [caseId]),
      ).rejects.toThrow(/cannot be deleted/);
      for (const sql of [
        `UPDATE refund_cases SET amount_cents = 1 WHERE id = $1`,
        `UPDATE refund_cases SET buyer_id = '${OTHER_BUYER}' WHERE id = $1`,
        `UPDATE refund_cases SET shop_id = '${OTHER_SHOP}' WHERE id = $1`,
        `UPDATE refund_cases SET currency = 'USD' WHERE id = $1`,
        `UPDATE refund_cases SET is_partial = true WHERE id = $1`,
        `UPDATE refund_cases SET created_at = now() WHERE id = $1`,
      ]) {
        await expect(ds.query(sql, [caseId])).rejects.toThrow(/immutable/);
      }
    });

    it('a status change without a matching event cannot be committed (deferred constraint trigger)', async () => {
      const { caseId } = await cancelCase();
      await expect(
        ds.query(`UPDATE refund_cases SET status = 'CLOSED' WHERE id = $1`, [
          caseId,
        ]),
      ).rejects.toThrow(/no matching event/);
      expect((await row(caseId!)).status).toBe('OPEN');
      // the event alone (status unchanged) is not enough either way round: status and event_seq must agree
      await expect(
        ds.transaction(async (m) => {
          await m.query(
            `INSERT INTO refund_case_events (case_id, seq, kind, actor_role, from_status, to_status, amount_cents) VALUES ($1, 2, 'ADMIN_OVERRIDE', 'ADMIN', 'OPEN', 'CLOSED', 10500)`,
            [caseId],
          );
          await m.query(
            `UPDATE refund_cases SET status = 'OPEN', event_seq = 2 WHERE id = $1`,
            [caseId],
          );
        }),
      ).rejects.toThrow(/no matching event/);
      // a legal pair commits
      await ds.transaction(async (m) => {
        await m.query(
          `INSERT INTO refund_case_events (case_id, seq, kind, actor_role, from_status, to_status, amount_cents) VALUES ($1, 2, 'ADMIN_OVERRIDE', 'ADMIN', 'OPEN', 'CLOSED', 10500)`,
          [caseId],
        );
        await m.query(
          `UPDATE refund_cases SET status = 'CLOSED', event_seq = 2, closed_at = now() WHERE id = $1`,
          [caseId],
        );
      });
      expect((await row(caseId!)).status).toBe('CLOSED');
    });

    it('status / source / amount / kind / role CHECK constraints reject bad values; the (source) key is unique', async () => {
      const { caseId, order } = await cancelCase();
      await expect(
        ds.query(
          `UPDATE refund_cases SET status = 'WHATEVER', event_seq = event_seq WHERE id = $1`,
          [caseId],
        ),
      ).rejects.toThrow();
      await expect(
        ds.query(
          `INSERT INTO refund_cases (order_id, source_type, source_id, shop_id, buyer_id, amount_cents, currency) VALUES ($1, 'CANCEL', $2, $3, $4, 0, 'TWD')`,
          [order.id, U(777001), SHOP, BUYER],
        ),
      ).rejects.toThrow();
      await expect(
        ds.query(
          `INSERT INTO refund_cases (order_id, source_type, source_id, shop_id, buyer_id, amount_cents, currency) VALUES ($1, 'CANCEL', $2, $3, $4, 100, 'TWD')`,
          [order.id, U(50000 + seq), SHOP, BUYER],
        ),
      ).rejects.toThrow(/uq_refund_cases_source|duplicate/);
    });

    it('migration down removes only the C2 objects and up can run again', async () => {
      const m = new RefundCases1724800000000();
      const probe = await openScratchDb('t_refund_cases_mig', { entities: [] });
      const qr = probe.createQueryRunner();
      await m.up(qr);
      await m.down(qr);
      await m.down(qr); // idempotent
      await m.up(qr);
      const n = await qr.query(
        `SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = current_schema() AND table_name IN ('refund_cases','refund_case_events')`,
      );
      expect(n[0].n).toBe(2);
      await qr.release();
      await dropScratchDb(probe, 't_refund_cases_mig');
    });
  });

  // ───────────────────────── INV-R1 audit persisted ─────────────────────────
  describe('INV-R1 audit rows are really persisted', () => {
    it('every state change leaves an audit_logs row (real AuditLogger, bounded poll)', async () => {
      const pino = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
      const real = new AuditLogger(
        pino as never,
        new AuditLogRepository(ds.getRepository(AuditLog)),
        ds,
      );
      const rec = new RefundCaseRecorder(real, notify as never);
      rec.now = () => NOW;
      const svc2 = new RefundCasesService(
        ds,
        rec,
        rma as never,
        { get: async () => null } as never,
      );
      const order = await newOrder();
      const created = await ds.transaction((m) =>
        rec.ensureForCancel(m, order, U(50000 + seq), STAFF),
      );
      await rec.publish(created);
      const id = created[0].caseId;
      await svc2.markPaid(seller, id, {});
      await svc2.confirm(buyer, id, {});
      await svc2.override(admin, id, {
        toStatus: S.OPEN,
        reason: 'audit check',
      });
      const expected = [
        'order.refund_case.open',
        'order.refund_case.seller_mark_paid',
        'order.refund_case.buyer_confirm',
        'order.refund_case.auto_close',
        'order.refund_case.admin_override',
      ];
      let rows: Array<{
        action: string;
        resource_id: string;
        reason: string | null;
      }> = [];
      for (let i = 0; i < 100; i += 1) {
        rows = await ds.query(
          `SELECT action, resource_id, reason FROM audit_logs WHERE resource_id = $1`,
          [id],
        );
        if (rows.length >= expected.length) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(rows.map((r) => r.action).sort()).toEqual([...expected].sort());
      expect(
        rows.find((r) => r.action === 'order.refund_case.admin_override')
          ?.reason,
      ).toBe('audit check');
      expect(rows.length).toBe((await events(id)).length);
    });
  });

  // ───────────────────────── RMA mirror ─────────────────────────
  describe('RMA cases: the RMA workflow stays the money truth', () => {
    async function rmaCase(
      rmaStatus: RmaStatus,
      proof: string | null = null,
      refund = '105.00',
    ) {
      const order = await newOrder({ status: 'REFUND_APPROVED' });
      const rmaId = U(70000 + seq);
      await ds.query(
        `INSERT INTO rma_requests (id, order_id, buyer_id, shop_id, status, reason, bank_info, refund_amount, refund_currency, refund_proof_url)
         VALUES ($1,$2,$3,$4,$5,'r','{}',$6,'TWD',$7)`,
        [rmaId, order.id, BUYER, SHOP, rmaStatus, refund, proof],
      );
      const rmaRow = {
        id: rmaId,
        orderId: order.id,
        shopId: SHOP,
        refundAmount: refund,
        refundProofUrl: proof,
      } as unknown as RmaRequest;
      const ch = await ds.transaction((m) =>
        recorder.ensureForRma(m, rmaRow, order, STAFF),
      );
      return { order, rmaId, rmaRow, caseId: ch[0].caseId };
    }

    it('seller mark-paid on an RMA case goes through RmaService.markRefundSent (not a case-only write)', async () => {
      const { caseId, rmaId } = await rmaCase(
        RmaStatus.REFUND_PENDING,
        'proof.png',
      );
      rma.markRefundSent.mockResolvedValue({});
      await svc.markPaid(seller, caseId, { note: 'sent' });
      expect(rma.markRefundSent).toHaveBeenCalledWith(
        OWNER,
        [UserRole.SELLER],
        rmaId,
        'sent',
      );
      expect(await kinds(caseId)).toEqual(['CREATED']); // the RMA hook writes the event, the stub RMA did not
    });

    it('the RMA hooks mirror REFUND_SENT and COMPLETED into the case in the RMA transaction; admin force is an override', async () => {
      const a = await rmaCase(RmaStatus.REFUND_PENDING, 'proof.png');
      await ds.transaction(async (m) => {
        const ch = await recorder.syncRmaSent(
          m,
          a.rmaRow,
          { id: OWNER, roles: [UserRole.SELLER], isShopOwner: true },
          'sent',
        );
        expect(ch.map((c) => c.to)).toEqual([S.SELLER_MARKED_PAID]);
      });
      await ds.transaction(async (m) => {
        const ch = await recorder.syncRmaCompleted(
          m,
          a.rmaRow,
          a.order,
          { id: BUYER, roles: [UserRole.BUYER] },
          'got it',
        );
        expect(ch.map((c) => c.to)).toEqual([S.BUYER_CONFIRMED, S.CLOSED]);
      });
      expect(await kinds(a.caseId)).toEqual([
        'CREATED',
        'SELLER_MARK_PAID',
        'BUYER_CONFIRM',
        'AUTO_CLOSE',
      ]);

      const b = await rmaCase(RmaStatus.REFUND_PENDING);
      await ds.transaction((m) =>
        recorder.syncRmaSent(
          m,
          b.rmaRow,
          { id: STAFF, roles: [UserRole.ADMIN], isShopOwner: false },
          'force',
        ),
      );
      await ds.transaction((m) =>
        recorder.syncRmaCompleted(
          m,
          b.rmaRow,
          b.order,
          { id: STAFF, roles: [UserRole.SUPER_ADMIN] },
          null,
        ),
      );
      const ev = await events(b.caseId);
      expect(
        ev.map(
          (e: {
            kind: string;
            actor_role: string;
            on_behalf_of: string | null;
          }) => [e.kind, e.actor_role, e.on_behalf_of],
        ),
      ).toEqual([
        ['CREATED', 'SYSTEM', null],
        ['ADMIN_OVERRIDE', 'ADMIN', 'SELLER'],
        ['ADMIN_OVERRIDE', 'SUPER_ADMIN', 'BUYER'],
        ['AUTO_CLOSE', 'SYSTEM', null],
      ]);
      // completion twice is a no-op
      await ds.transaction((m) =>
        recorder.syncRmaCompleted(
          m,
          b.rmaRow,
          b.order,
          { id: BUYER, roles: [UserRole.BUYER] },
          null,
        ),
      );
      expect(await kinds(b.caseId)).toHaveLength(4);
    });

    it('a completion with no case yet (legacy / never opened) opens it and closes it', async () => {
      const order = await newOrder({ status: 'REFUND_APPROVED' });
      const rmaRow = {
        id: U(80000 + seq),
        orderId: order.id,
        shopId: SHOP,
        refundAmount: '10.00',
      } as unknown as RmaRequest;
      const ch = await ds.transaction((m) =>
        recorder.syncRmaCompleted(
          m,
          rmaRow,
          order,
          { id: BUYER, roles: [UserRole.BUYER] },
          null,
        ),
      );
      expect(ch.map((c) => c.to)).toEqual([
        S.OPEN,
        S.BUYER_CONFIRMED,
        S.CLOSED,
      ]);
    });

    it('buyer confirm on an RMA case runs RmaService.confirmCompleted; override-to-confirmed runs forceComplete; a completed RMA case cannot be reopened', async () => {
      const { caseId, rmaId, rmaRow } = await rmaCase(
        RmaStatus.REFUND_SENT,
        'p',
      );
      await ds.transaction((m) =>
        recorder.syncRmaSent(
          m,
          rmaRow,
          { id: OWNER, roles: [UserRole.SELLER], isShopOwner: true },
          null,
        ),
      );
      rma.confirmCompleted.mockResolvedValue({});
      await svc.confirm(buyer, caseId, { note: 'ok' });
      expect(rma.confirmCompleted).toHaveBeenCalledWith(
        BUYER,
        [UserRole.BUYER],
        rmaId,
        'ok',
      );

      const other = await rmaCase(RmaStatus.REFUND_PENDING);
      rma.forceComplete.mockResolvedValue({});
      await svc.override(admin, other.caseId, {
        toStatus: S.BUYER_CONFIRMED,
        reason: 'buyer asked us',
      });
      expect(rma.forceComplete).toHaveBeenCalledWith(
        STAFF,
        [UserRole.ADMIN],
        other.rmaId,
        'Updated by support', // party-visible RMA note: never the override reason
        'buyer asked us', // the reason goes to the case event only
      );
      expect(await kinds(other.caseId)).toEqual(['CREATED']); // the stub RMA wrote nothing

      // reopening a case that the RMA completed is refused
      await ds.transaction((m) =>
        recorder.syncRmaCompleted(
          m,
          other.rmaRow,
          other.order,
          { id: BUYER, roles: [UserRole.BUYER] },
          null,
        ),
      );
      await expectCode(
        svc.override(admin, other.caseId, {
          toStatus: S.OPEN,
          reason: 'try to reopen',
        }),
        409,
        'REFUND_CASE_INVALID_TRANSITION',
      );
    });

    it('confirm is refused while the RMA has not reached REFUND_SENT, and the case is untouched', async () => {
      const { caseId } = await rmaCase(RmaStatus.REFUND_PENDING);
      await expectCode(
        svc.confirm(buyer, caseId, {}),
        409,
        'REFUND_CASE_INVALID_TRANSITION',
      );
      expect(rma.confirmCompleted).not.toHaveBeenCalled();
    });

    it('a dispute on an RMA case is case-only (the RMA has no "not received" step); re-marking after it is case-only too', async () => {
      const { caseId, rmaId, rmaRow } = await rmaCase(
        RmaStatus.REFUND_SENT,
        'p',
      );
      await ds.transaction((m) =>
        recorder.syncRmaSent(
          m,
          rmaRow,
          { id: OWNER, roles: [UserRole.SELLER], isShopOwner: true },
          null,
        ),
      );
      await svc.dispute(buyer, caseId, { note: 'no money' });
      expect((await row(caseId)).status).toBe('BUYER_DISPUTED');
      await svc.markPaid(seller, caseId, { reference: 'second transfer' });
      expect((await row(caseId)).status).toBe('SELLER_MARKED_PAID');
      expect(rma.markRefundSent).not.toHaveBeenCalled();
      expect(rmaId).toBeDefined();
    });
  });

  // ───────────────────────── tracking: list, filters, summary, aging ─────────────────────────
  describe('tracking (C2-2 / C2-3)', () => {
    let ids: Record<string, string>;
    const dayAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);

    beforeAll(async () => {
      // an isolated population: its own shops and buyers so the filters below are exact
      const B = U(9001);
      const O = U(9002);
      const SH = U(9003);
      await ds.query(
        `INSERT INTO users (id, email, password_hash, full_name, roles) VALUES ($1,'track-buyer@example.com','x','Track Buyer','BUYER'), ($2,'track-owner@example.com','x','Track Owner','SELLER')`,
        [B, O],
      );
      await ds.query(
        `INSERT INTO shops (id, owner_id, name, tax_id, country_code, document_url) VALUES ($1,$2,'Track Shop','33333333','TW','u')`,
        [SH, O],
      );
      const mk = async (
        key: string,
        total: string,
        ageDays: number,
        extra: { partial?: number } = {},
      ) => {
        seq += 1;
        const oid = U(2000 + seq);
        await ds.getRepository(Order).insert({
          regionCode: 'TW',
          id: oid,
          code: `TR-${key}`,
          buyerId: B,
          shopId: SH,
          status: 'CANCELLED',
          subtotal: total,
          shippingFee: '0.00',
          total,
          currency: 'TWD',
          paymentMethod: PaymentMethod.OFF_PLATFORM,
          shippingAddress: { fullName: 'a' },
        } as never);
        const order = await ds
          .getRepository(Order)
          .findOneByOrFail({ id: oid });
        let changes: RefundCaseChange[];
        if (extra.partial) {
          const r = {
            id: U(3000 + seq),
            refundAmount: (Number(total) - extra.partial).toFixed(2),
          } as unknown as RmaRequest;
          changes = await ds.transaction((m) =>
            recorder.ensureForRma(m, r, order, STAFF),
          );
        } else {
          changes = await ds.transaction((m) =>
            recorder.ensureForCancel(m, order, U(4000 + seq), STAFF),
          );
        }
        // age the case (created_at is immutable by trigger: disable it only for this fixture)
        await ds.query(
          'ALTER TABLE refund_cases DISABLE TRIGGER trg_refund_cases_guard',
        );
        await ds.query(
          'UPDATE refund_cases SET created_at = $2 WHERE id = $1',
          [changes[0].caseId, dayAgo(ageDays)],
        );
        await ds.query(
          'ALTER TABLE refund_cases ENABLE TRIGGER trg_refund_cases_guard',
        );
        return changes[0].caseId;
      };
      ids = {
        a: await mk('A', '100.00', 1),
        b: await mk('B', '200.00', 5),
        c: await mk('C', '300.00', 10),
        d: await mk('D', '400.00', 40, { partial: 100 }),
        e: await mk('E', '50.00', 0),
      };
      await svc.markPaid(actor(O, UserRole.SELLER), ids.b, {});
      await svc.markPaid(actor(O, UserRole.SELLER), ids.c, {});
      await svc.dispute(actor(B, UserRole.BUYER), ids.c, { note: 'missing' });
      await svc.markPaid(actor(O, UserRole.SELLER), ids.e, {});
      await svc.confirm(actor(B, UserRole.BUYER), ids.e, {});
    });

    const list = async (f: Record<string, unknown>, size = 50) => {
      const { parseRefundCaseFilter } = await import('./refund-case-query');
      return (
        await svc.listAdmin(
          parseRefundCaseFilter({ buyerId: U(9001), ...f } as never),
          { page: 1, pageSize: size },
          [UserRole.ADMIN],
          'spec-actor',
        )
      ).data;
    };
    const codes = (d: { items: Array<{ orderCode: string }> }) =>
      d.items.map((i) => i.orderCode).sort();

    it('shop picker: shops with cases, searched by name; a shop-bound staff account is offered its own only', async () => {
      const shops = async (q: string) => (await svc.listCaseShops(q, [UserRole.CS], STAFF)).data.items;
      expect(await shops('track sh')).toEqual([{ id: U(9003), name: 'Track Shop' }]);
      expect(await shops('no such shop')).toEqual([]);
      expect(await shops('%')).toEqual([]); // typed text is not a pattern
      rma.staffShopLimit.mockResolvedValueOnce(SHOP);
      expect((await shops('')).map((s) => s.id)).not.toContain(U(9003));
    });

    it('lists newest first with pagination meta', async () => {
      const d = await list({}, 2);
      expect(d.meta).toEqual({ page: 1, pageSize: 2, total: 5, totalPages: 3 });
      expect(d.items.map((i) => i.orderCode)).toEqual(['TR-E', 'TR-A']);
    });

    it.each([
      ['status', { status: 'OPEN' }, ['TR-A', 'TR-D']],
      [
        'status list',
        { status: 'SELLER_MARKED_PAID,BUYER_DISPUTED' },
        ['TR-B', 'TR-C'],
      ],
      ['closed', { status: 'CLOSED' }, ['TR-E']],
      ['partial', { kind: 'partial' }, ['TR-D']],
      ['full', { kind: 'full' }, ['TR-A', 'TR-B', 'TR-C', 'TR-E']],
      ['source RMA', { source: 'RMA' }, ['TR-D']],
      [
        'amount range',
        { minAmount: '100', maxAmount: '300' },
        ['TR-A', 'TR-B', 'TR-C', 'TR-D'],
      ],
      ['amount min only', { minAmount: '200.01' }, ['TR-C', 'TR-D']],
      ['shop', { shopId: U(9003) }, ['TR-A', 'TR-B', 'TR-C', 'TR-D', 'TR-E']],
      ['other shop', { shopId: U(3) }, []],
      ['order code', { orderCode: 'TR-C' }, ['TR-C']],
      [
        'date range (taipei days)',
        { from: '2026-11-10', to: '2026-11-19' },
        ['TR-A', 'TR-B', 'TR-C'],
      ],
    ])('filter: %s', async (_n, f, expected) => {
      expect(codes(await list(f as Record<string, unknown>))).toEqual(expected);
    });

    it('overdue: nothing is overdue while the setting is off; with refundOverdueDays = 7 the unclosed cases older than 7 days are', async () => {
      expect(codes(await list({ overdue: 'true' }))).toEqual([]);
      expect(codes(await list({ overdue: 'false' }))).toHaveLength(5);
      overdueDays = 7;
      expect(codes(await list({ overdue: 'true' }))).toEqual(['TR-C', 'TR-D']);
      expect(codes(await list({ overdue: 'false' }))).toEqual([
        'TR-A',
        'TR-B',
        'TR-E',
      ]);
      const items = (await list({})).items;
      const d = items.find((i) => i.orderCode === 'TR-D')!;
      expect(d).toMatchObject({
        ageDays: 40,
        overdue: true,
        isPartial: true,
        source: 'RMA',
      });
      const e = items.find((i) => i.orderCode === 'TR-E')!;
      expect(e).toMatchObject({ overdue: false, status: 'CLOSED' });
    });

    it('rejects bad filters with 400', async () => {
      const { parseRefundCaseFilter } = await import('./refund-case-query');
      for (const bad of [
        { status: 'NOPE' },
        { from: '2026-02-30' },
        { from: '2026-11-20', to: '2026-11-01' },
        { minAmount: '9', maxAmount: '1' },
      ]) {
        expect(() => parseRefundCaseFilter(bad as never)).toThrow();
      }
    });

    it('summary counters and per-currency amounts are DB aggregates of the same filter', async () => {
      overdueDays = 7;
      const s = (await svc.summary({ buyerId: U(9001) }, [UserRole.ADMIN], 'spec-actor')).data;
      expect(s.counts).toEqual({
        open: 2,
        awaitingBuyer: 1,
        disputed: 1,
        buyerConfirmed: 0,
        closed: 1,
        total: 5,
        overdue: 2,
      });
      expect(s.amounts).toEqual([
        {
          currency: 'TWD',
          total: '950.00',
          open: '400.00',
          awaitingBuyer: '200.00',
          disputed: '300.00',
          buyerConfirmed: '0.00',
          closed: '50.00',
          overdue: '600.00',
        },
      ]);
      // ... with a filter
      const partial = (await svc.summary({ buyerId: U(9001), partial: true }, [UserRole.ADMIN], 'spec-actor'))
        .data;
      expect(partial.counts.total).toBe(1);
      expect(partial.amounts[0]).toMatchObject({
        total: '300.00',
        open: '300.00',
      }); // the RMA refunded 300 of 400
    });

    it('detail has the event history with who/when/from/to', async () => {
      const d = (await svc.getAdmin(ids.c, [UserRole.ADMIN], 'spec-actor')).data;
      expect(d.events.map((e) => [e.kind, e.from, e.to])).toEqual([
        ['CREATED', null, 'OPEN'],
        ['SELLER_MARK_PAID', 'OPEN', 'SELLER_MARKED_PAID'],
        ['BUYER_DISPUTE', 'SELLER_MARKED_PAID', 'BUYER_DISPUTED'],
      ]);
      expect(d.shop).toEqual({ id: U(9003), name: 'Track Shop' });
      expect(d.actions).toEqual(['OVERRIDE']);
      expect((await svc.getAdmin(ids.c, [UserRole.CS], 'spec-actor')).data.actions).toEqual([]); // CS / ACCOUNTANT read, they cannot override
      await expectCode(svc.getAdmin(U(999998), [UserRole.ADMIN], 'spec-actor'), 404, 'REFUND_CASE_NOT_FOUND');
    });

    it('INV-R5-ish: the summary equals what the list adds up to (cents, per currency)', async () => {
      const all = (await list({}, 100)).items;
      const sum = all.reduce(
        (a, i) => a + BigInt(i.amount.replace('.', '')),
        0n,
      );
      const s = (await svc.summary({ buyerId: U(9001) }, [UserRole.ADMIN], 'spec-actor')).data;
      expect(BigInt(s.amounts[0].total.replace('.', ''))).toBe(sum);
      expect(s.counts.total).toBe(all.length);
    });
  });

  it('exports the source enum values the UI relies on', () => {
    expect(Object.values(RefundCaseSource)).toEqual(['CANCEL', 'RMA']);
  });
});
