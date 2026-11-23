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
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { Shop } from '../../shops/entities/shop.entity';
import { User } from '../../users/entities/user.entity';
import { Order } from '../entities/order.entity';
import { RmaRequest } from '../entities/rma-request.entity';
import { RefundCaseEvent } from './entities/refund-case-event.entity';
import { RefundCase } from './entities/refund-case.entity';
import { RefundCaseStatus as S } from './refund-case.constants';
import { RefundCaseRecorder } from './refund-case.recorder';
import { MAX_DISPUTES, RefundCasesService } from './refund-cases.service';

/** C2 review round 1 (A1..A5, security M1/I1/I3, code minors) on real Postgres. */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)(
  'refund cases, review round 1 (real DB)',
  () => {
    jest.setTimeout(180000);
    let ds: DataSource;
    let recorder: RefundCaseRecorder;
    let svc: RefundCasesService;
    const audit = { info: jest.fn(), error: jest.fn(), warn: jest.fn() };
    const notify = {
      toShopOwner: jest.fn(),
      toUser: jest.fn(),
      dispatch: jest.fn(),
    };
    const NOW = new Date('2026-11-20T04:00:00.000Z');
    const U = (n: number) =>
      `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const BUYER = U(1);
    const OWNER = U(2);
    const SHOP = U(3);
    const STAFF = U(7);
    const OWNER_BUYER_SHOP = U(8); // a shop owned by BUYER (self dealing)
    const actor = (id: string, ...roles: UserRole[]) =>
      ({ id, roles }) as unknown as AuthUser;
    const buyer = actor(BUYER, UserRole.BUYER);
    const seller = actor(OWNER, UserRole.SELLER);
    const admin = actor(STAFF, UserRole.ADMIN);
    let seq = 0;

    /** a minimal RMA: the stub RmaService performs the RMA step for real (status change + mirror in one transaction) */
    const rmaStub = {
      markRefundSent: jest.fn(),
      confirmCompleted: jest.fn(),
      forceComplete: jest.fn(),
    staffShopLimit: jest.fn().mockResolvedValue(null), // N1: platform staff / admin: no shop limit
    };

    beforeAll(async () => {
      ds = await openScratchDb('t_refund_r1', {
        entities: [User, Shop, Order, RmaRequest, RefundCase, RefundCaseEvent],
        synchronize: true,
      });
      const qr = ds.createQueryRunner();
      await qr.query('DROP TABLE IF EXISTS "refund_case_events"');
      await qr.query('DROP TABLE IF EXISTS "refund_cases"');
      await new RefundCases1724800000000().up(qr);
      await qr.release();
      for (const [id, email] of [
        [BUYER, 'b@x.io'],
        [OWNER, 'o@x.io'],
        [STAFF, 's@x.io'],
      ]) {
        await ds.query(
          `INSERT INTO users (id, email, password_hash, full_name, roles) VALUES ($1,$2,'x',$2,'BUYER')`,
          [id, email],
        );
      }
      await ds.query(
        `INSERT INTO shops (id, owner_id, name, tax_id, country_code, document_url) VALUES ($1,$2,'S1','11111111','TW','u'), ($3,$4,'S2','22222222','TW','u')`,
        [SHOP, OWNER, OWNER_BUYER_SHOP, BUYER],
      );
      recorder = new RefundCaseRecorder(audit as never, notify as never);
      recorder.now = () => NOW;
      svc = new RefundCasesService(
        ds,
        recorder,
        rmaStub as never,
        { get: async () => null } as never,
      );
      svc.now = () => NOW;
    });
    afterAll(async () => {
      await dropScratchDb(ds, 't_refund_r1');
    });
    beforeEach(() => {
      jest.clearAllMocks();
      rmaStub.markRefundSent.mockImplementation(
        async (id: string, roles: UserRole[], rmaId: string, note?: string) =>
          rmaSend(rmaId, { id, roles }, note ?? null),
      );
      rmaStub.confirmCompleted.mockImplementation(
        async (id: string, roles: UserRole[], rmaId: string, note?: string) =>
          rmaComplete(rmaId, { id, roles }, note ?? null),
      );
      rmaStub.forceComplete.mockImplementation(
        async (
          id: string,
          roles: UserRole[],
          rmaId: string,
          note?: string,
          caseNote?: string,
        ) => rmaComplete(rmaId, { id, roles }, caseNote ?? note ?? null),
      );
    });

    type Q = { query: DataSource['query'] };
    const rmaRow = async (rmaId: string, q: Q = ds) =>
      (await q.query('SELECT * FROM rma_requests WHERE id = $1', [rmaId]))[0];
    const rmaEntity = async (rmaId: string, q: Q = ds) => {
      const r = await rmaRow(rmaId, q);
      return {
        id: rmaId,
        orderId: r.order_id,
        shopId: r.shop_id,
        refundAmount: r.refund_amount,
        refundProofUrl: r.refund_proof_url,
      } as unknown as RmaRequest;
    };

    /** what RmaService.markRefundSent does to the RMA and its case, in one transaction (RMA row first) */
    async function rmaSend(
      rmaId: string,
      who: { id: string; roles: UserRole[] },
      note: string | null,
    ) {
      await ds.transaction(async (m) => {
        const r = (
          await m.query(
            'SELECT status FROM rma_requests WHERE id = $1 FOR UPDATE',
            [rmaId],
          )
        )[0];
        if (r.status !== RmaStatus.REFUND_PENDING)
          throw Object.assign(new Error('RMA_NOT_PENDING'), {
            getStatus: () => 409,
          });
        await m.query(
          `UPDATE rma_requests SET status = 'REFUND_SENT' WHERE id = $1`,
          [rmaId],
        );
        const isOwner = await recorder.isShopOwner(m, SHOP, who.id);
        await recorder.syncRmaSent(
          m,
          await rmaEntity(rmaId, m),
          { ...who, isShopOwner: isOwner },
          note,
        );
      });
    }
    async function rmaComplete(
      rmaId: string,
      who: { id: string; roles: UserRole[] },
      note: string | null,
    ) {
      await ds.transaction(async (m) => {
        const r = (
          await m.query(
            'SELECT status, order_id FROM rma_requests WHERE id = $1 FOR UPDATE',
            [rmaId],
          )
        )[0];
        if (r.status === RmaStatus.COMPLETED) return;
        await m.query(
          `UPDATE rma_requests SET status = 'COMPLETED' WHERE id = $1`,
          [rmaId],
        );
        const order = await m.findOneByOrFail(Order, { id: r.order_id });
        await recorder.syncRmaCompleted(
          m,
          await rmaEntity(rmaId, m),
          order,
          who,
          note,
        );
      });
    }

    async function newOrder(over: Record<string, unknown> = {}) {
      seq += 1;
      const id = U(1000 + seq);
      await ds.getRepository(Order).insert({
        regionCode: 'TW',
        id,
        code: `R1-${seq}`,
        buyerId: BUYER,
        shopId: SHOP,
        status: 'CANCELLED',
        subtotal: '100.00',
        shippingFee: '0.00',
        total: '100.00',
        currency: 'TWD',
        paymentMethod: PaymentMethod.OFF_PLATFORM,
        shippingAddress: { fullName: 'a' },
        ...over,
      } as never);
      return ds.getRepository(Order).findOneByOrFail({ id });
    }
    async function cancelCase(over: Record<string, unknown> = {}) {
      const order = await newOrder(over);
      const ch = await ds.transaction((m) =>
        recorder.ensureForCancel(m, order, U(50000 + seq), STAFF),
      );
      return ch[0].caseId;
    }
    async function rmaCase(
      rmaStatus: RmaStatus = RmaStatus.REFUND_PENDING,
      proof: string | null = 'p.png',
    ) {
      const order = await newOrder({ status: 'REFUND_APPROVED' });
      const rmaId = U(70000 + seq);
      await ds.query(
        `INSERT INTO rma_requests (id, order_id, buyer_id, shop_id, status, reason, bank_info, refund_amount, refund_currency, refund_proof_url) VALUES ($1,$2,$3,$4,$5,'r','{}','100.00','TWD',$6)`,
        [rmaId, order.id, BUYER, SHOP, rmaStatus, proof],
      );
      const ch = await ds.transaction(async (m) =>
        recorder.ensureForRma(m, await rmaEntity(rmaId), order, STAFF),
      );
      return { caseId: ch[0].caseId, rmaId, order };
    }
    const events = (id: string) =>
      ds.query(
        'SELECT * FROM refund_case_events WHERE case_id = $1 ORDER BY seq',
        [id],
      );
    const kinds = async (id: string) =>
      (await events(id)).map((e: { kind: string }) => e.kind);
    const row = async (id: string) =>
      (await ds.query('SELECT * FROM refund_cases WHERE id = $1', [id]))[0];
    async function code(p: Promise<unknown>) {
      return p.then(
        () => 0,
        (e: { getStatus?: () => number }) => e.getStatus?.() ?? -1,
      );
    }

    // ───────────────────────── A1 ─────────────────────────
    describe('A1: the case never contradicts the RMA', () => {
      it('(a) after a dispute the buyer may confirm (both sources); the RMA source goes through the RMA', async () => {
        const c = await cancelCase();
        await svc.markPaid(seller, c, {});
        await svc.dispute(buyer, c, { note: 'not yet' });
        await svc.confirm(buyer, c, { note: 'arrived' });
        expect(await kinds(c)).toEqual([
          'CREATED',
          'SELLER_MARK_PAID',
          'BUYER_DISPUTE',
          'BUYER_CONFIRM',
          'AUTO_CLOSE',
        ]);
        expect((await events(c))[3]).toMatchObject({
          actor_role: 'BUYER',
          from_status: 'BUYER_DISPUTED',
        });

        const r = await rmaCase();
        await rmaSend(r.rmaId, seller, 'sent');
        await svc.dispute(buyer, r.caseId, { note: 'not yet' });
        expect((await row(r.caseId)).status).toBe('BUYER_DISPUTED');
        await svc.confirm(buyer, r.caseId, {});
        expect(rmaStub.confirmCompleted).toHaveBeenCalledWith(
          BUYER,
          [UserRole.BUYER],
          r.rmaId,
          undefined,
        );
        expect((await rmaRow(r.rmaId)).status).toBe('COMPLETED');
        expect((await row(r.caseId)).status).toBe('CLOSED');
        expect(
          (await events(r.caseId)).map(
            (e: { kind: string; actor_role: string }) =>
              `${e.kind}/${e.actor_role}`,
          ),
        ).toEqual([
          'CREATED/SYSTEM',
          'SELLER_MARK_PAID/SELLER',
          'BUYER_DISPUTE/BUYER',
          'BUYER_CONFIRM/BUYER',
          'AUTO_CLOSE/SYSTEM',
        ]);
      });

      it('(b) an admin force-complete of the RMA while the case is OPEN / DISPUTED is an ADMIN_OVERRIDE by staff, never the buyer and never a fake RMA_SYNC; other staff are RMA_SYNC without "on behalf of the buyer"', async () => {
        const a = await rmaCase();
        await rmaComplete(
          a.rmaId,
          { id: STAFF, roles: [UserRole.ADMIN] },
          null,
        );
        expect(
          (await events(a.caseId)).map((e: Record<string, unknown>) => [
            e.kind,
            e.actor_role,
            e.on_behalf_of,
            e.note,
          ]),
        ).toEqual([
          ['CREATED', 'SYSTEM', null, 'RMA refund owed'],
          ['ADMIN_OVERRIDE', 'ADMIN', 'BUYER', 'RMA force-completed'],
          ['AUTO_CLOSE', 'SYSTEM', null, 'Case closed'],
        ]);
        const b = await rmaCase();
        await rmaSend(b.rmaId, seller, null);
        await svc.dispute(buyer, b.caseId, { note: 'nothing' });
        await rmaComplete(
          b.rmaId,
          { id: STAFF, roles: [UserRole.SUPER_ADMIN] },
          'phone call with the buyer',
        );
        const ev = await events(b.caseId);
        expect(ev[ev.length - 2]).toMatchObject({
          kind: 'ADMIN_OVERRIDE',
          actor_role: 'SUPER_ADMIN',
          from_status: 'BUYER_DISPUTED',
          note: 'phone call with the buyer',
        });
        const c = await rmaCase();
        await rmaComplete(c.rmaId, { id: STAFF, roles: [UserRole.CS] }, null);
        expect((await events(c.caseId))[1]).toMatchObject({
          kind: 'RMA_SYNC',
          actor_role: 'STAFF',
          on_behalf_of: null,
        });
      });

      it('(c) mark-paid on an RMA case always needs the RMA step while the RMA is REFUND_PENDING, also after an override to DISPUTED / OPEN', async () => {
        const r = await rmaCase();
        // override to DISPUTED is refused while the RMA has not sent the refund (it would contradict it)
        expect(
          await code(
            svc.override(admin, r.caseId, {
              toStatus: S.BUYER_DISPUTED,
              reason: 'try',
            }),
          ),
        ).toBe(409);
        expect((await row(r.caseId)).status).toBe('OPEN');
        // the seller marks paid: it runs the RMA step (markRefundSent), not a case-only write
        await svc.markPaid(seller, r.caseId, { note: 'x' });
        expect(rmaStub.markRefundSent).toHaveBeenCalledTimes(1);
        expect((await rmaRow(r.rmaId)).status).toBe('REFUND_SENT');
        expect((await row(r.caseId)).status).toBe('SELLER_MARKED_PAID');
        // the RMA without proof cannot be marked sent by the seller: the RMA error surfaces, the case stays OPEN
        const np = await rmaCase(RmaStatus.REFUND_PENDING, null);
        rmaStub.markRefundSent.mockRejectedValueOnce(
          Object.assign(new Error('proof'), { getStatus: () => 409 }),
        );
        expect(await code(svc.markPaid(seller, np.caseId, {}))).toBe(409);
        expect((await row(np.caseId)).status).toBe('OPEN');
      });

      it("(d) reopening clears the stamps of the earlier round; the buyer's confirm after a re-close is not a silent no-op", async () => {
        const c = await cancelCase();
        await svc.markPaid(seller, c, { reference: 'T-1' });
        await svc.confirm(buyer, c, {});
        let r = await row(c);
        expect(
          [r.seller_marked_at, r.buyer_confirmed_at, r.closed_at].every(
            Boolean,
          ),
        ).toBe(true);
        await svc.override(admin, c, {
          toStatus: S.OPEN,
          reason: 'closed by mistake',
        });
        r = await row(c);
        expect([
          r.seller_marked_at,
          r.seller_reference,
          r.buyer_confirmed_at,
          r.closed_at,
          r.disputed_at,
        ]).toEqual([null, null, null, null, null]);
        await svc.override(admin, c, {
          toStatus: S.CLOSED,
          reason: 'settled by phone',
        });
        expect((await row(c)).buyer_confirmed_at).toBeNull();
        expect(await code(svc.confirm(buyer, c, {}))).toBe(409); // not "already confirmed"
      });

      it('(e) override to OPEN while the RMA already sent the refund is refused (the seller would be stuck), override to PAID / DISPUTED is allowed then', async () => {
        const r = await rmaCase();
        await rmaSend(r.rmaId, seller, null);
        expect(
          await code(
            svc.override(admin, r.caseId, {
              toStatus: S.OPEN,
              reason: 'reset',
            }),
          ),
        ).toBe(409);
        await svc.override(admin, r.caseId, {
          toStatus: S.BUYER_DISPUTED,
          reason: 'buyer phoned: not received',
        });
        expect((await row(r.caseId)).status).toBe('BUYER_DISPUTED');
        // re-marking after the dispute is case-only (the RMA already sent)
        await svc.markPaid(seller, r.caseId, { reference: 'T-2' });
        expect((await row(r.caseId)).status).toBe('SELLER_MARKED_PAID');
        expect(rmaStub.markRefundSent).not.toHaveBeenCalled();
      });

      it('race: 8 racers (dispute, confirm, re-mark, overrides, RMA send / complete) never leave a case that contradicts its RMA, nor a broken chain', async () => {
        const bad: string[] = [];
        for (let round = 0; round < 25; round += 1) {
          const r = await rmaCase();
          if (round % 2) await rmaSend(r.rmaId, seller, null);
          const ops = [
            () => svc.markPaid(seller, r.caseId, {}),
            () => svc.dispute(buyer, r.caseId, { note: 'race' }),
            () => svc.confirm(buyer, r.caseId, {}),
            () =>
              svc.override(admin, r.caseId, {
                toStatus: S.OPEN,
                reason: 'race one',
              }),
            () =>
              svc.override(admin, r.caseId, {
                toStatus: S.BUYER_DISPUTED,
                reason: 'race two',
              }),
            () =>
              svc.override(admin, r.caseId, {
                toStatus: S.SELLER_MARKED_PAID,
                reason: 'race three',
              }),
            () => rmaSend(r.rmaId, seller, null),
            () =>
              rmaComplete(
                r.rmaId,
                { id: STAFF, roles: [UserRole.ADMIN] },
                'race complete',
              ),
          ];
          const pick = ops.sort(() => ((round * 7919) % 3) - 1).slice(0, 8);
          const rs = await Promise.allSettled(pick.map((f) => f()));
          for (const x of rs) {
            if (x.status === 'rejected') {
              const e = x.reason as {
                getStatus?: () => number;
                code?: string;
                message?: string;
              };
              if (e.getStatus?.() !== 409)
                bad.push(`round ${round}: ${String(e.code ?? e.message)}`);
            }
          }
          const c = await row(r.caseId);
          const rm = (await rmaRow(r.rmaId)).status as string;
          const okPair =
            (rm === 'REFUND_PENDING' && c.status === 'OPEN') ||
            (rm === 'REFUND_SENT' &&
              (c.status === 'SELLER_MARKED_PAID' ||
                c.status === 'BUYER_DISPUTED')) ||
            (rm === 'COMPLETED' && c.status === 'CLOSED');
          if (!okPair)
            bad.push(`round ${round}: case=${String(c.status)} rma=${rm}`);
          const ev = await events(r.caseId);
          let prev: string | null = null;
          ev.forEach(
            (
              e: { seq: number; from_status: string | null; to_status: string },
              i: number,
            ) => {
              if (e.seq !== i + 1 || e.from_status !== prev)
                bad.push(`round ${round}: chain broken at ${i}`);
              prev = e.to_status;
            },
          );
          if (c.status !== prev || c.event_seq !== ev.length)
            bad.push(`round ${round}: row != last event`);
        }
        expect(bad).toEqual([]);
      });
    });

    // ───────────────────────── A2 ─────────────────────────
    it('A2: ADMIN_OVERRIDE is idempotent, also to BUYER_CONFIRMED on a CLOSED case (no new events, no audit rows), also under 8 racers', async () => {
      const c = await cancelCase();
      await svc.override(admin, c, {
        toStatus: S.BUYER_CONFIRMED,
        reason: 'confirmed in chat',
      });
      const n = (await events(c)).length;
      audit.info.mockClear();
      await svc.override(admin, c, {
        toStatus: S.BUYER_CONFIRMED,
        reason: 'again',
      });
      await svc.override(admin, c, { toStatus: S.CLOSED, reason: 'again' });
      expect((await events(c)).length).toBe(n);
      expect(audit.info).not.toHaveBeenCalled();
      const d = await cancelCase();
      await Promise.all(
        Array.from({ length: 8 }, () =>
          svc.override(admin, d, {
            toStatus: S.BUYER_CONFIRMED,
            reason: 'double click',
          }),
        ),
      );
      expect(await kinds(d)).toEqual([
        'CREATED',
        'ADMIN_OVERRIDE',
        'AUTO_CLOSE',
      ]);
    });

    // ───────────────────────── A4 ─────────────────────────
    describe('A4: database guards cannot be bypassed by rewinding or stamping', () => {
      const fails = (sql: string, params: unknown[], re: RegExp) =>
        expect(ds.query(sql, params)).rejects.toThrow(re);

      it('cannot rewind status + event_seq, change stamps without an event, or skip / fake an event', async () => {
        const c = await cancelCase();
        await svc.markPaid(seller, c, {});
        await svc.confirm(buyer, c, {}); // CLOSED, seq 4
        await fails(
          `UPDATE refund_cases SET status = 'OPEN', event_seq = 1 WHERE id = $1`,
          [c],
          /no matching event/,
        );
        await fails(
          `UPDATE refund_cases SET status = 'OPEN', event_seq = 4 WHERE id = $1`,
          [c],
          /no matching event/,
        );
        await fails(
          `UPDATE refund_cases SET closed_at = now() WHERE id = $1`,
          [c],
          /no matching event/,
        );
        await fails(
          `UPDATE refund_cases SET seller_marked_at = now() WHERE id = $1`,
          [c],
          /no matching event/,
        );
        await fails(
          `UPDATE refund_cases SET buyer_confirmed_at = NULL WHERE id = $1`,
          [c],
          /no matching event/,
        );
        await fails(
          `UPDATE refund_cases SET disputed_at = now() WHERE id = $1`,
          [c],
          /no matching event/,
        );
        await fails(
          `UPDATE refund_cases SET seller_reference = 'x' WHERE id = $1`,
          [c],
          /no matching event/,
        );
        // an event with a gap, a wrong from_status or another amount cannot be appended
        const ins = (seqN: number, from: string, amount: number) =>
          ds.query(
            `INSERT INTO refund_case_events (case_id, seq, kind, actor_role, from_status, to_status, amount_cents) VALUES ($1,$2,'ADMIN_OVERRIDE','ADMIN',$3,'OPEN',$4)`,
            [c, seqN, from, amount],
          );
        await expect(ins(9, 'CLOSED', 10000)).rejects.toThrow(/out of order/);
        await expect(ins(5, 'OPEN', 10000)).rejects.toThrow(/out of order/);
        await expect(ins(5, 'CLOSED', 1)).rejects.toThrow(/amount differs/);
        await expect(ins(4, 'CLOSED', 10000)).rejects.toThrow(); // duplicate seq
        await expect(
          ds.query(
            `INSERT INTO refund_case_events (case_id, seq, kind, actor_role, from_status, to_status, amount_cents) VALUES ($1,1,'CREATED','SYSTEM',NULL,'OPEN',10000)`,
            [U(999111)],
          ),
        ).rejects.toThrow();
        // a legal manual pair still commits (event first, then the row), and nothing else changed
        await ds.transaction(async (m) => {
          await m.query(
            `INSERT INTO refund_case_events (case_id, seq, kind, actor_role, from_status, to_status, amount_cents) VALUES ($1,5,'ADMIN_OVERRIDE','ADMIN','CLOSED','OPEN',10000)`,
            [c],
          );
          await m.query(
            `UPDATE refund_cases SET status = 'OPEN', event_seq = 5, closed_at = NULL, seller_marked_at = NULL, seller_reference = NULL, buyer_confirmed_at = NULL, disputed_at = NULL WHERE id = $1`,
            [c],
          );
        });
        expect((await row(c)).status).toBe('OPEN');
        // the service keeps working afterwards (the old rewind bricked the case)
        await svc.markPaid(seller, c, {});
        expect((await row(c)).status).toBe('SELLER_MARKED_PAID');
      });

      it('event_seq may move only one step at a time (also with a pre-inserted event)', async () => {
        const c = await cancelCase();
        await expect(
          ds.transaction(async (m) => {
            await m.query(
              `ALTER TABLE refund_case_events DISABLE TRIGGER trg_refund_case_events_insert_guard`,
            );
            await m.query(
              `INSERT INTO refund_case_events (case_id, seq, kind, actor_role, from_status, to_status, amount_cents) VALUES ($1,3,'ADMIN_OVERRIDE','ADMIN','OPEN','CLOSED',10000)`,
              [c],
            );
            await m.query(
              `UPDATE refund_cases SET status = 'CLOSED', event_seq = 3, closed_at = now() WHERE id = $1`,
              [c],
            ); // +2
          }),
        ).rejects.toThrow(/no matching event/);
        expect((await row(c)).status).toBe('OPEN');
      });

      it('L5: an orphan event (right seq / from / amount, but the case never moved) is rejected at commit', async () => {
        const c = await cancelCase();
        await fails(
          `INSERT INTO refund_case_events (case_id, seq, kind, actor_role, from_status, to_status, amount_cents) VALUES ($1,2,'ADMIN_OVERRIDE','ADMIN','OPEN','CLOSED',10000)`,
          [c],
          /no matching event move/,
        );
        expect(await events(c)).toHaveLength(1);
        // the service keeps working
        await svc.markPaid(seller, c, {});
        expect((await row(c)).status).toBe('SELLER_MARKED_PAID');
      });

      it('L5: stamps must fit the status of the event they come with (forged / stale stamps are refused), each status', async () => {
        const mk = async () => {
          const c = await cancelCase();
          return c;
        };
        const step = (
          c: string,
          seqN: number,
          from: string,
          to: string,
          set: string,
        ) =>
          ds.transaction(async (m) => {
            await m.query(
              `INSERT INTO refund_case_events (case_id, seq, kind, actor_role, from_status, to_status, amount_cents) VALUES ($1,$2,'ADMIN_OVERRIDE','ADMIN',$3,$4,10000)`,
              [c, seqN, from, to],
            );
            await m.query(
              `UPDATE refund_cases SET status = '${to}', event_seq = ${seqN}, ${set} WHERE id = $1`,
              [c],
            );
          });
        const stamps = /stamps do not fit status/;
        // OPEN -> PAID without a seller_marked_at; with a closed_at that does not belong to it
        await expect(
          step(
            await mk(),
            2,
            'OPEN',
            'SELLER_MARKED_PAID',
            'seller_marked_at = NULL',
          ),
        ).rejects.toThrow(stamps);
        await expect(
          step(
            await mk(),
            2,
            'OPEN',
            'SELLER_MARKED_PAID',
            'seller_marked_at = now(), closed_at = now()',
          ),
        ).rejects.toThrow(stamps);
        await expect(
          step(
            await mk(),
            2,
            'OPEN',
            'SELLER_MARKED_PAID',
            'seller_marked_at = now(), buyer_confirmed_at = now()',
          ),
        ).rejects.toThrow(stamps);
        // CLOSED without closed_at, or with a dispute stamp
        await expect(
          step(await mk(), 2, 'OPEN', 'CLOSED', 'closed_at = NULL'),
        ).rejects.toThrow(stamps);
        await expect(
          step(
            await mk(),
            2,
            'OPEN',
            'CLOSED',
            'closed_at = now(), disputed_at = now()',
          ),
        ).rejects.toThrow(stamps);
        // DISPUTED needs disputed_at and keeps the seller stamps of the round
        const d = await mk();
        await svc.markPaid(seller, d, {});
        await expect(
          step(
            d,
            3,
            'SELLER_MARKED_PAID',
            'BUYER_DISPUTED',
            'disputed_at = NULL',
          ),
        ).rejects.toThrow(stamps);
        await expect(
          step(
            d,
            3,
            'SELLER_MARKED_PAID',
            'BUYER_DISPUTED',
            `disputed_at = now(), seller_marked_at = '2001-01-01'`,
          ),
        ).rejects.toThrow(stamps);
        // BUYER_CONFIRMED needs buyer_confirmed_at
        await expect(
          step(
            d,
            3,
            'SELLER_MARKED_PAID',
            'BUYER_CONFIRMED',
            'buyer_confirmed_at = NULL',
          ),
        ).rejects.toThrow(stamps);
        // a legal one commits
        await step(
          d,
          3,
          'SELLER_MARKED_PAID',
          'BUYER_DISPUTED',
          'disputed_at = now()',
        );
        expect((await row(d)).status).toBe('BUYER_DISPUTED');
      });

      it('L5: updated_at is server controlled (an edit of it is overwritten)', async () => {
        const c = await cancelCase();
        await ds.query(
          `UPDATE refund_cases SET updated_at = '2001-01-01' WHERE id = $1`,
          [c],
        );
        expect(
          new Date((await row(c)).updated_at).getFullYear(),
        ).toBeGreaterThan(2020);
      });

      it('L5: the first event has no from_status', async () => {
        const o = await newOrder();
        await ds
          .query(
            `INSERT INTO refund_cases (id, order_id, source_type, source_id, shop_id, buyer_id, amount_cents, currency) VALUES ($1,$2,'CANCEL',$3,$4,$5,100,'TWD')`,
            [U(880001), o.id, U(880002), SHOP, BUYER],
          )
          .catch(() => undefined);
        await expect(
          ds.transaction(async (m) => {
            await m.query(
              `INSERT INTO refund_cases (id, order_id, source_type, source_id, shop_id, buyer_id, amount_cents, currency) VALUES ($1,$2,'CANCEL',$3,$4,$5,100,'TWD')`,
              [U(880003), o.id, U(880004), SHOP, BUYER],
            );
            await m.query(
              `INSERT INTO refund_case_events (case_id, seq, kind, actor_role, from_status, to_status, amount_cents) VALUES ($1,1,'CREATED','SYSTEM','OPEN','OPEN',100)`,
              [U(880003)],
            );
          }),
        ).rejects.toThrow(/no from_status/);
      });
    });

    // ───────────────────────── security / code minors ─────────────────────────
    it('defence in depth: even a case/RMA pair that was forced apart in SQL cannot be made worse by a case-only step', async () => {
      // case DISPUTED but the RMA says REFUND_PENDING: the seller's re-mark must go through the RMA step, not case-only
      const a = await rmaCase();
      await rmaSend(a.rmaId, seller, null);
      await svc.dispute(buyer, a.caseId, { note: 'nothing' });
      await ds.query(
        `UPDATE rma_requests SET status = 'REFUND_PENDING' WHERE id = $1`,
        [a.rmaId],
      );
      await svc.markPaid(seller, a.caseId, { note: 're-send' });
      expect(rmaStub.markRefundSent).toHaveBeenCalledTimes(1);
      expect((await rmaRow(a.rmaId)).status).toBe('REFUND_SENT');
      // case SELLER_MARKED_PAID but the RMA says REFUND_PENDING: a case-only dispute is refused
      const b = await rmaCase();
      await rmaSend(b.rmaId, seller, null);
      await ds.query(
        `UPDATE rma_requests SET status = 'REFUND_PENDING' WHERE id = $1`,
        [b.rmaId],
      );
      expect(
        await code(svc.dispute(buyer, b.caseId, { note: 'nothing' })),
      ).toBe(409);
      expect((await row(b.caseId)).status).toBe('SELLER_MARKED_PAID');
    });

    it('M1: a shop owner who is also the buyer cannot confirm alone (409 SELF_DEALING, flagged in the view); an admin can', async () => {
      const order = await newOrder({
        buyerId: BUYER,
        shopId: OWNER_BUYER_SHOP,
      });
      const ch = await ds.transaction((m) =>
        recorder.ensureForCancel(m, order, U(60000 + seq), STAFF),
      );
      const c = ch[0].caseId;
      await svc.markPaid(buyer, c, {}); // the owner (same account) marks paid
      const view = (await svc.getOwn(buyer, c)).data;
      expect(view.selfDealing).toBe(true);
      expect(view.actions).toEqual([]); // seen as the seller (already paid)
      expect(await code(svc.confirm(buyer, c, {}))).toBe(409);
      expect((await row(c)).status).toBe('SELLER_MARKED_PAID');
      await svc.override(admin, c, {
        toStatus: S.BUYER_CONFIRMED,
        reason: 'verified with the bank statement',
      });
      expect((await row(c)).status).toBe('CLOSED');
    });

    it('I3: after MAX_DISPUTES disputes the buyer is sent to support (409), and no further notification is raised', async () => {
      const c = await cancelCase();
      for (let i = 0; i < MAX_DISPUTES; i += 1) {
        await svc.markPaid(seller, c, { reference: `T${i}` });
        await svc.dispute(buyer, c, { note: `round ${i}` });
      }
      await svc.markPaid(seller, c, {});
      notify.dispatch.mockClear();
      expect(await code(svc.dispute(buyer, c, { note: 'one more' }))).toBe(409);
      expect(notify.dispatch).not.toHaveBeenCalled();
      await svc.confirm(buyer, c, {}); // confirming is still possible
      expect((await row(c)).status).toBe('CLOSED');
    });

    it('M3 (round 2): an override that runs through the RMA passes a NEUTRAL note to the RMA (party-visible review_note / order history) and keeps the reason in the case event only', async () => {
      const r = await rmaCase();
      await rmaSend(r.rmaId, seller, null);
      await svc.override(admin, r.caseId, {
        toStatus: S.BUYER_CONFIRMED,
        reason: 'INTERNAL: seller is a friend of the CEO',
      });
      expect(rmaStub.forceComplete).toHaveBeenCalledWith(
        STAFF,
        [UserRole.ADMIN],
        r.rmaId,
        'Updated by support',
        'INTERNAL: seller is a friend of the CEO',
      );
      for (const who of [buyer, seller]) {
        expect(
          JSON.stringify((await svc.getOwn(who, r.caseId)).data.events),
        ).not.toMatch(/INTERNAL/);
      }
      expect(
        JSON.stringify((await svc.getAdmin(r.caseId, [UserRole.ADMIN], 'spec-actor')).data.events),
      ).toMatch(/INTERNAL/);
      const p = await rmaCase();
      await svc.override(admin, p.caseId, {
        toStatus: S.SELLER_MARKED_PAID,
        reason: 'INTERNAL: pay now',
      });
      expect(rmaStub.markRefundSent).toHaveBeenLastCalledWith(
        STAFF,
        [UserRole.ADMIN],
        p.rmaId,
        'Updated by support',
        {
          force: true,
          caseNote: 'INTERNAL: pay now',
        },
      );
    });

    it('L4: after the dispute cap DISPUTE is not offered; an admin override starts a new round (counter reset); the cap is exactly 3', async () => {
      expect(MAX_DISPUTES).toBe(3);
      const c = await cancelCase();
      for (let i = 0; i < 3; i += 1) {
        await svc.markPaid(seller, c, { reference: `T${i}` });
        expect((await svc.getOwn(buyer, c)).data.actions).toContain('DISPUTE');
        await svc.dispute(buyer, c, { note: `round ${i}` });
      }
      expect(
        (await kinds(c)).filter((k: string) => k === 'BUYER_DISPUTE'),
      ).toHaveLength(3);
      await svc.markPaid(seller, c, {});
      expect((await svc.getOwn(buyer, c)).data.actions).toEqual(['CONFIRM']); // no DISPUTE any more
      expect(await code(svc.dispute(buyer, c, { note: 'fourth' }))).toBe(409);
      await svc.override(admin, c, {
        toStatus: S.OPEN,
        reason: 'support reviewed, new round',
      });
      await svc.markPaid(seller, c, {});
      expect((await svc.getOwn(buyer, c)).data.actions).toEqual([
        'CONFIRM',
        'DISPUTE',
      ]);
      await svc.dispute(buyer, c, { note: 'again after the reset' });
      expect((await row(c)).status).toBe('BUYER_DISPUTED');
    });

    it('N5: an override to the status the case already has is a no-op: no event, and it does NOT reset the dispute counter; a changing override does', async () => {
      const c = await cancelCase();
      for (let i = 0; i < 3; i += 1) {
        await svc.markPaid(seller, c, {});
        await svc.dispute(buyer, c, { note: `round ${i}` });
      }
      const n = (await events(c)).length;
      await svc.override(admin, c, {
        toStatus: S.BUYER_DISPUTED,
        reason: 'same status, no new round',
      });
      expect((await events(c)).length).toBe(n);
      await svc.markPaid(seller, c, {});
      expect(await code(svc.dispute(buyer, c, { note: 'fourth' }))).toBe(409);
      await svc.override(admin, c, { toStatus: S.OPEN, reason: 'new round' });
      await svc.markPaid(seller, c, {});
      await svc.dispute(buyer, c, { note: 'first of the new round' });
      expect((await row(c)).status).toBe('BUYER_DISPUTED');
    });

    it('AUTO_CLOSE after an override says nothing about the buyer confirming; the one-sided window is reported', async () => {
      const c = await cancelCase();
      await svc.override(admin, c, { toStatus: S.CLOSED, reason: 'settled' });
      const ev = (await svc.getOwn(buyer, c)).data.events;
      expect(JSON.stringify(ev)).not.toMatch(/Buyer confirmed/);
      const { parseRefundCaseFilter } = await import('./refund-case-query');
      const list = (
        await svc.listAdmin(parseRefundCaseFilter({ from: '2026-11-01' }), {
          page: 1,
          pageSize: 5,
        }, [UserRole.ADMIN], 'spec-actor')
      ).data;
      expect(list.window).toEqual({
        from: '2026-10-31T16:00:00.000Z',
        to: '2027-11-01T16:00:00.000Z',
      });
      expect(
        (await svc.summary(parseRefundCaseFilter({ from: '2026-11-01' }), [UserRole.ADMIN], 'spec-actor')).data
          .window,
      ).not.toBeNull();
      expect((await svc.summary({}, [UserRole.ADMIN], 'spec-actor')).data.window).toBeNull();
    });

    it('stamps follow the round: re-marking clears disputed_at, confirming clears it too; RMA_SYNC events are redacted for parties and recorded as STAFF', async () => {
      const c = await cancelCase();
      await svc.markPaid(seller, c, {});
      await svc.dispute(buyer, c, { note: 'nothing' });
      expect((await row(c)).disputed_at).not.toBeNull();
      await svc.markPaid(seller, c, { reference: 'again' });
      expect((await row(c)).disputed_at).toBeNull();
      await svc.dispute(buyer, c, { note: 'still nothing' });
      await svc.confirm(buyer, c, {});
      expect((await row(c)).disputed_at).toBeNull(); // a finished round is no longer disputed

      const r = await rmaCase();
      await rmaComplete(
        r.rmaId,
        { id: STAFF, roles: [UserRole.CS] },
        'INTERNAL: cs note',
      );
      const ev = (await svc.getOwn(buyer, r.caseId)).data.events;
      const sync = ev.find((e) => e.kind === 'RMA_SYNC')!;
      expect(sync).toMatchObject({
        actorRole: 'STAFF',
        note: 'Updated by support',
        onBehalfOf: null,
      });
      expect(JSON.stringify(ev)).not.toMatch(/INTERNAL/);
    });

    it('L2: a NUL byte in note / reference / reason is a 400 on mark-paid, confirm, dispute and override', async () => {
      const c = await cancelCase();
      expect(await code(svc.markPaid(seller, c, { note: 'a\u0000b' }))).toBe(
        400,
      );
      expect(await code(svc.markPaid(seller, c, { reference: '\u0000' }))).toBe(
        400,
      );
      await svc.markPaid(seller, c, {});
      expect(await code(svc.confirm(buyer, c, { note: 'x\u0000' }))).toBe(400);
      expect(await code(svc.dispute(buyer, c, { note: 'nul\u0000nul' }))).toBe(
        400,
      );
      expect(
        await code(
          svc.override(admin, c, { toStatus: S.OPEN, reason: 'r\u0000eason' }),
        ),
      ).toBe(400);
      expect((await row(c)).status).toBe('SELLER_MARKED_PAID');
    });

    it('I1: parties do not see the internal reason of an override; staff do', async () => {
      const c = await cancelCase();
      await svc.override(admin, c, {
        toStatus: S.SELLER_MARKED_PAID,
        reason: 'INTERNAL: seller is a friend of the CEO',
      });
      for (const who of [buyer, seller]) {
        const ev = (await svc.getOwn(who, c)).data.events;
        expect(JSON.stringify(ev)).not.toMatch(/INTERNAL/);
        expect(ev[1].note).toBe('Updated by support');
      }
      expect(JSON.stringify((await svc.getAdmin(c, [UserRole.ADMIN], 'spec-actor')).data.events)).toMatch(
        /INTERNAL/,
      );
    });

    it('code minor 5: an admin override to BUYER_DISPUTED does not raise the "buyer reports" notification', async () => {
      const c = await cancelCase();
      await svc.markPaid(seller, c, {});
      notify.dispatch.mockClear();
      await svc.override(admin, c, {
        toStatus: S.BUYER_DISPUTED,
        reason: 'buyer phoned',
      });
      expect(notify.dispatch).not.toHaveBeenCalled();
    });

    it('code minor 7: a failing audit logger never fails the request that already committed', async () => {
      const boom = new RefundCaseRecorder(
        {
          info: () => {
            throw new Error('audit down');
          },
        } as never,
        notify as never,
      );
      boom.now = () => NOW;
      const s2 = new RefundCasesService(
        ds,
        boom,
        rmaStub as never,
        { get: async () => null } as never,
      );
      const c = await cancelCase();
      await expect(s2.markPaid(seller, c, {})).resolves.toBeDefined();
      expect((await row(c)).status).toBe('SELLER_MARKED_PAID');
      expect(boom.auditFailures).toBeGreaterThan(0);
    });

    it('ageDays is a floor (not a ceil), recorded at the closing time once closed', async () => {
      const c = await cancelCase();
      await ds.query(
        'ALTER TABLE refund_cases DISABLE TRIGGER trg_refund_cases_guard',
      );
      await ds.query(`UPDATE refund_cases SET created_at = $2 WHERE id = $1`, [
        c,
        new Date(NOW.getTime() - 2.9 * 86_400_000),
      ]);
      await ds.query(
        'ALTER TABLE refund_cases ENABLE TRIGGER trg_refund_cases_guard',
      );
      expect((await svc.getAdmin(c, [UserRole.ADMIN], 'spec-actor')).data.ageDays).toBe(2);
    });

    it('syncRmaSent only mirrors from OPEN / BUYER_DISPUTED: from SELLER_MARKED_PAID or CLOSED it writes nothing', async () => {
      const r = await rmaCase();
      await rmaSend(r.rmaId, seller, null); // OPEN -> SELLER_MARKED_PAID
      const n = (await events(r.caseId)).length;
      const out = await ds.transaction(async (m) =>
        recorder.syncRmaSent(
          m,
          await rmaEntity(r.rmaId, m),
          { id: OWNER, roles: [UserRole.SELLER], isShopOwner: true },
          null,
        ),
      );
      expect(out).toEqual([]);
      await rmaComplete(r.rmaId, buyer, null);
      const out2 = await ds.transaction(async (m) =>
        recorder.syncRmaSent(
          m,
          await rmaEntity(r.rmaId, m),
          { id: OWNER, roles: [UserRole.SELLER], isShopOwner: true },
          null,
        ),
      );
      expect(out2).toEqual([]);
      expect((await events(r.caseId)).length).toBe(n + 2); // only the completion (BUYER_CONFIRM + AUTO_CLOSE)
    });
  },
);
