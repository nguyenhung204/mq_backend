jest.mock('archiver', () => ({ ZipArchive: class {} }));

import 'reflect-metadata';
import { AuthzApp, Actor, bootAuthzApp, errShape, Res, uuid } from '../testing/authz-app-kit';
import { IDOR_CASES, IdorCase, fill, obligationOn, ownerOf } from '../testing/authz-idor-cases';
import { buildSide, buildWorld, SideWorld, World } from '../testing/authz-world';
import { guardAllows, loadRouteTable } from '../testing/route-table';
import { UserRole } from '../constants/user-role';

/**
 * AREA E (1)+(2): IDOR over HTTP on the real app. The case table (authz-idor-cases.ts) lists every route whose path carries the
 * id of something that BELONGS to someone; this spec runs each row against a fresh pair of marketplaces:
 *   - STRANGERS (the buyer of another shop-side, the seller of another shop, the buyer of the same shop on a seller route, nobody):
 *     the answer is 401 / 403 / 404 (nothing else), the body carries none of the owner's data (a sentinel planted in every free
 *     text column), and the database row the route would touch is byte for byte unchanged;
 *   - the OWNER sends the same request and is served (positive control: without it a broken fixture, which answers 404 to
 *     everybody, would make the test pass for nothing);
 *   - no EXISTENCE ORACLE: the answer a stranger gets for a real id equals the answer for an id that does not exist (status, error
 *     code, message). Pinned `it.failing` where it does not (KNOWN_ORACLE_LEAKS), with the repro in the title.
 * Every fixture is built per test (new users, shop, rows): safe under --randomize and repeated runs.
 * Shop-bound STAFF (WAREHOUSE / CS / ACCOUNTANT with users.shop_id) are confined to their own shop (decision N1), see the shop-bound describe.
 */

// Routes of the case table where a stranger still learns that the id exists (403 / 409 for a real id, 404 for a ghost).
// Repro (any of them): sellerB (or buyerB) calls the route with an id of shop A's resource -> 403 FORBIDDEN; with a random uuid -> 404 *_NOT_FOUND.
// Cause: the service answers FORBIDDEN after the lookup (OrderAccessService deniedAs 'forbidden', RmaService.assertShopOrReviewAccess, promotions / review-reply
// owner checks) instead of NOT_FOUND. Severity low (ids are random uuids) but it breaks "no existence difference". Refund cases, notifications, wallet,
// dividend credits, products, inventory, reviews (buyer side) and GET /orders/:id already answer identically.
const KNOWN_ORACLE_LEAKS = new Set<string>([
  'DELETE /products/:productId/reviews/:reviewId/reply',
  'DELETE /rma/:rmaId/evidence',
  'GET /promotions/:promotionId',
  'GET /rma/:rmaId',
  'PATCH /orders/:orderId/status',
  'PATCH /promotions/:promotionId',
  'POST /admin/rma/:rmaId/approve',
  'POST /admin/rma/:rmaId/reject',
  'POST /orders/:orderId/cancel',
  'POST /orders/:orderId/payment-dispute',
  'POST /orders/:orderId/payment-proof',
  'POST /orders/:orderId/payment/confirm',
  'POST /orders/:orderId/payment/reject',
  'POST /orders/:orderId/rma',
  'POST /products/:productId/reviews/:reviewId/reply',
  'POST /rma/:rmaId/accept-return',
  'POST /rma/:rmaId/approve',
  'POST /rma/:rmaId/confirm-completed',
  'POST /rma/:rmaId/confirm-goods-received',
  'POST /rma/:rmaId/dispute',
  'POST /rma/:rmaId/evidence',
  'POST /rma/:rmaId/goods-return-issue',
  'POST /rma/:rmaId/goods-return-shipped',
  'POST /rma/:rmaId/goods-return-tracking',
  'POST /rma/:rmaId/refund-proof',
  'POST /rma/:rmaId/refund-sent',
  'POST /rma/:rmaId/reject',
  'POST /rma/:rmaId/reject-return',
  'POST /rma/:rmaId/return-received',
  'POST /rma/:rmaId/return-shipped',
]);

// Routes with an id in the path that are NOT in the case table, each with the reason. Anything else fails the completeness test.
const NOT_COVERED: Array<[match: (key: string) => boolean, reason: string]> = [
  [(k) => /^(GET|POST) \/(products\/listing|reviews|shops\/:shopId\/storefront)/.test(k) || k === 'GET /products/:productId/reviews' || k === 'GET /products/:productId/reviews/summary',
    'public catalogue by design (no login): nothing in the response belongs to a caller'],
  [(k) => k === 'GET /shops/:shopId/payment-profile',
    'the shop bank / QR profile is meant to be shown to buyers at checkout (handover 5.2); only its field set is asserted (authz-lists spec)'],
  [(k) => /^(GET) \/marketing\/folders/.test(k),
    'marketing material shared with every seller (VIEW_MKT_MAT): not owned by anyone'],
  [(k) => /\/sub-accounts\/(invites\/)?:id$/.test(k) || /^(GET|POST) \/admin\/accounts\/:id\//.test(k),
    'sub-account tree routes: owner / tree confinement lives in authz-sub-accounts.db.spec.ts'],
  [(k) => k === 'POST /products/:productId/reviews',
    'creating a review has no owned id in the path; the foreign orderId in the body is a mass-assignment case (authz-lists spec)'],
];

// A route that neither BUYER nor SELLER passes at the guard is a staff-only desk: the id is not owned by a buyer or seller, the wiring sweep
// proves every lower role gets 403 and route-authz.spec holds the truth table. Anything a BUYER or SELLER can pass MUST be in the case table.
const STAFF_ONLY_REASON = 'staff-only desk: neither BUYER nor SELLER passes the guard (wiring sweep + route-authz truth table)';

describe('IDOR over HTTP (AREA E-1/E-2)', () => {
  let t: AuthzApp;
  let w: World;

  beforeAll(async () => {
    t = await bootAuthzApp('idor');
    w = await buildWorld(t); // side B (the strangers), admin, platform staff; side A is rebuilt for every test
  }, 120_000);
  afterAll(async () => t.close());
  afterEach(() => expect(t.throttled()).toBe(0));

  const snapshot = async (c: IdorCase, s: SideWorld): Promise<string | null> => {
    if (!c.touches) return null;
    const [tableCol, key] = c.touches(s);
    const [table, col = 'id'] = tableCol.split('.');
    const rows = await t.ds.query(`SELECT * FROM "${table}" WHERE "${col}" = $1 ORDER BY 1`, [key]);
    return JSON.stringify(rows);
  };

  const send = (actor: Actor | null, c: IdorCase, params: Record<string, string>, s: SideWorld): Promise<Res> => {
    const { method, path } = fill(c.key, params);
    return t.call(actor, method, path, { body: c.body?.(s), file: c.file });
  };

  const strangers = (c: IdorCase, A: SideWorld): Array<[string, Actor | null]> => {
    const B = w.B;
    const base: Array<[string, Actor | null]> =
      c.res === 'buyer'
        ? [['buyer of another shop', B.buyer], ['seller of another shop', B.owner], ['nobody', null]]
        : [['seller of another shop', B.owner], ['buyer of another shop', B.buyer], ['buyer of this shop', A.buyer], ['nobody', null]];
    return [...base, ...(c.extraAttackers?.(A) ?? [])];
  };

  const ghostParams = (c: IdorCase, A: SideWorld) => Object.fromEntries(Object.keys(c.params(A)).map((k) => [k, uuid()]));

  describe.each(IDOR_CASES.map((c) => [c.key, c] as const))('%s', (key, c) => {
    it('strangers are refused (401/403/404), see no owner data, change nothing; the owner is served', async () => {
      const A = await buildSide(t, 'A', c.side);
      await c.prep?.(t, A);
      const before = await snapshot(c, A);
      for (const [label, actor] of strangers(c, A)) {
        const res = await send(actor, c, c.params(A), A);
        const expected = actor === null ? [401] : [403, 404];
        expect({ who: label, status: res.status, ok: expected.includes(res.status) }).toEqual({ who: label, status: res.status, ok: true });
        expect(res.text).not.toContain(A.sentinel);
        expect(res.text).not.toContain(A.shopId);
        expect(res.text).not.toContain(A.buyer.email);
      }
      expect(await snapshot(c, A)).toEqual(before);

      if (c.ownerMode === 'none') return;
      const owner = await send(ownerOf(c, A, w), c, c.params(A), A);
      if (c.ownerMode === 'ok') {
        expect({ key, status: owner.status, msg: owner.body?.message }).toEqual({ key, status: expect.any(Number), msg: owner.body?.message });
        expect(owner.status).toBeGreaterThanOrEqual(200);
        expect(owner.status).toBeLessThan(300);
      } else {
        expect([401, 403, 404]).not.toContain(owner.status);
        expect(owner.status).toBeLessThan(500);
        expect(owner.body?.data?.code).not.toBe('VALIDATION_ERROR'); // the request reached the business rules
      }
    });

    const oracle = KNOWN_ORACLE_LEAKS.has(key) ? it.failing : it;
    oracle(`no existence oracle: a stranger gets the same answer for a real id and for an id that does not exist${KNOWN_ORACLE_LEAKS.has(key) ? ' (KNOWN: see report)' : ''}`, async () => {
      const A = await buildSide(t, 'A', c.side);
      await c.prep?.(t, A);
      const ghost = ghostParams(c, A);
      for (const [label, actor] of strangers(c, A).filter(([l]) => l.includes('another shop'))) {
        const real = await send(actor, c, c.params(A), A);
        const none = await send(actor, c, ghost, A);
        expect({ who: label, ...errShape(real) }).toEqual({ who: label, ...errShape(none) });
      }
    });
  });

  // ── shop-bound STAFF (users.shop_id = shop B) acting on shop A ───────────────────────────────────────────────────────
  // Owner decision N1 (2026-11-23): a staff member (WAREHOUSE / CS / ACCOUNTANT) BOUND to a shop (users.shop_id set) reads and writes
  // ONLY the resources of that shop, like a SELLER (handover 5.2: "mỗi nhân viên thuộc MỘT shop"). PLATFORM staff (no shop) keep the
  // ALL scope of the matrix on every shop (admin-inventory.confinement.http.spec). The role-permission matrix is unchanged.
  // Reads and writes are refused with 403/404, the row stays byte for byte, and no owner data leaks; the same staff still works on its own shop.
  describe('shop-bound staff on another shop (N1: confined to the own shop, like a seller)', () => {
    const byKey = (key: string) => IDOR_CASES.find((c) => c.key === key) as IdorCase;
    const staffOf = (role: 'wh' | 'cs' | 'acc') => w.B.staff[role];
    const roleName = { wh: UserRole.WAREHOUSE, cs: UserRole.CS, acc: UserRole.ACCOUNTANT } as const;
    const routes = loadRouteTable();
    const run = async (key: string, who: Actor | ((s: SideWorld) => Actor)) => {
      const c = byKey(key);
      const A = await buildSide(t, 'A', c.side);
      await c.prep?.(t, A);
      return { A, c, res: await send(typeof who === 'function' ? who(A) : who, c, c.params(A), A) };
    };

    // E-1 reads and writes that used to succeed for staff bound to ANOTHER shop (14 writes + 6 reads); now refused
    it.each([
      ['GET /orders/:orderId', 'wh'], ['GET /orders/:orderId', 'cs'], ['GET /orders/:orderId', 'acc'],
      ['GET /rma/:rmaId', 'wh'], ['GET /rma/:rmaId', 'cs'], ['GET /inventory/transfers/:transferId', 'wh'],
      ['POST /inventory/slips/:slipId/approve', 'wh'], ['POST /inventory/slips/:slipId/reject', 'wh'],
      ['POST /inventory/transfers/:transferId/approve', 'wh'], ['POST /inventory/transfers/:transferId/receive', 'wh'],
      ['POST /inventory/transfers/:transferId/cancel', 'wh'],
      ['POST /rma/:rmaId/approve', 'wh'], ['POST /rma/:rmaId/approve', 'cs'], ['POST /rma/:rmaId/reject', 'cs'],
      ['POST /rma/:rmaId/return-received', 'wh'], ['POST /rma/:rmaId/accept-return', 'cs'], ['POST /rma/:rmaId/reject-return', 'cs'],
      ['POST /rma/:rmaId/goods-return-shipped', 'wh'], ['POST /rma/:rmaId/goods-return-tracking', 'cs'], ['POST /rma/:rmaId/refund-sent', 'cs'],
    ] as const)('E-1 %s as %s of shop B must not act on shop A (403/404), row unchanged', async (key, role) => {
      const c = byKey(key);
      const A = await buildSide(t, 'A', c.side);
      await c.prep?.(t, A);
      const before = await snapshot(c, A);
      const res = await send(staffOf(role), c, c.params(A), A);
      expect([403, 404]).toContain(res.status);
      expect(res.text).not.toContain(A.sentinel);
      expect(await snapshot(c, A)).toEqual(before);
    });

    it('GET /cs/customers/:userId (+ /orders): CS bound to shop B cannot read a customer who only bought from shop A', async () => {
      for (const key of ['GET /cs/customers/:userId', 'GET /cs/customers/:userId/orders']) {
        const { A, res } = await run(key, staffOf('cs'));
        expect([403, 404]).toContain(res.status);
        expect(res.text).not.toContain(A.sentinel);
        expect(res.text).not.toContain(A.buyer.email);
      }
    });

    // Sweep: EVERY row of the case table, every shop-B staff role the guard lets through, against a shop-A resource.
    describe.each(IDOR_CASES.map((c) => [c.key, c] as const))('sweep %s', (key, c) => {
      const route = routes.find((r) => r.key === key)!;
      const roles = (['wh', 'cs', 'acc'] as const).filter((r) => guardAllows(route, [roleName[r]]));
      if (roles.length === 0) {
        it('no shop-staff role passes the guard (nothing to sweep)', () => undefined);
        return;
      }
      it.each(roles)('%s of shop B: refused (403/404), no data, row unchanged', async (role) => {
        const A = await buildSide(t, 'A', c.side);
        await c.prep?.(t, A);
        const before = await snapshot(c, A);
        const res = await send(staffOf(role), c, c.params(A), A);
        expect({ key, role, status: res.status, ok: [403, 404].includes(res.status) }).toEqual({ key, role, status: res.status, ok: true });
        expect(res.text).not.toContain(A.sentinel);
        expect(res.text).not.toContain(A.shopId);
        expect(await snapshot(c, A)).toEqual(before);
      });
    });

    // Lists / desks: a shop-bound staff account sees ONLY its own shop; platform staff see every shop.
    describe('lists of the staff desks', () => {
      const desks: Array<[path: string, roles: Array<'wh' | 'cs' | 'acc'>]> = [
        ['/admin/orders', ['wh', 'cs', 'acc']], ['/orders', ['wh', 'cs', 'acc']], ['/admin/rma', ['wh', 'cs']], ['/rma', ['wh', 'cs']],
        ['/admin/inventory/slips', ['wh']], ['/admin/shops', ['wh', 'acc']], ['/admin/refund-cases', ['cs', 'acc']], ['/cs/customers', ['cs', 'acc']],
      ];
      it.each(desks.flatMap(([path, roles]) => roles.map((r) => [path, r] as const)))('GET %s as %s of shop B: no row of shop A', async (path, role) => {
        const A = await buildSide(t, 'A');
        const res = await t.call(staffOf(role), 'GET', path, { query: { pageSize: '100' } });
        expect({ path, role, status: res.status }).toEqual({ path, role, status: 200 });
        expect(res.text).not.toContain(A.shopId);
        expect(res.text).not.toContain(A.sentinel);
        expect(res.text).not.toContain(A.buyer.email);
      });
      it.each(desks.flatMap(([path, roles]) => roles.map((r) => [path, r] as const)).filter(([p]) => p !== '/orders' && p !== '/rma'))(
        'GET %s as platform %s: sees shop A',
        async (path, role) => {
          const A = await buildSide(t, 'A');
          const res = await t.call(w.platform[role], 'GET', path, { query: { pageSize: '100' } });
          expect({ path, role, status: res.status }).toEqual({ path, role, status: 200 });
          expect(res.text).toContain(path === '/cs/customers' ? A.buyer.email : A.shopId);
        },
      );
      it('GET /inventory/slips?shopId=<shop A> as WAREHOUSE bound to shop B: the requested shop is ignored, only shop B is listed', async () => {
        const A = await buildSide(t, 'A');
        const res = await t.call(staffOf('wh'), 'GET', '/inventory/slips', { query: { shopId: A.shopId } });
        expect(res.status).toBe(200);
        expect(res.text).not.toContain(A.sentinel);
        expect(res.text).not.toContain(A.slipId);
        const platform = await t.call(w.platform.wh, 'GET', '/inventory/slips', { query: { shopId: A.shopId } });
        expect(platform.status).toBe(200);
        expect(platform.text).toContain(A.slipId); // platform WAREHOUSE still picks any shop
      });
      it.each(['wh', 'cs'] as const)('GET /products?shopId=<shop A> as %s bound to shop B: the requested shop is ignored, no product of shop A (hidden ones included)', async (role) => {
        const A = await buildSide(t, 'A');
        const bound = await t.call(staffOf(role), 'GET', '/products', { query: { shopId: A.shopId, pageSize: '100' } });
        const platform = await t.call(w.platform[role], 'GET', '/products', { query: { shopId: A.shopId, pageSize: '100' } });
        expect([bound.status, platform.status]).toEqual([200, 200]);
        expect(bound.text).not.toContain(A.hiddenProductId);
        expect(bound.text).not.toContain(A.productId);
        expect(bound.text).not.toContain(A.sentinel);
        expect(platform.text).toContain(A.hiddenProductId); // platform staff still browse any shop
      });
      it('GET /admin/orders/fulfillment-complaints: bound staff see the complaints of their shop only', async () => {
        const A = await buildSide(t, 'A');
        // SQL: an open complaint of the buyer of shop A about their paid order
        const complaintId = await t.ins('order_fulfillment_complaints', { order_id: A.paidOrderId, buyer_id: A.buyer.id, shop_id: A.shopId, reason: `late ${A.sentinel}`, status: 'OPEN' });
        const bound = await t.call(staffOf('cs'), 'GET', '/admin/orders/fulfillment-complaints');
        const platform = await t.call(w.platform.cs, 'GET', '/admin/orders/fulfillment-complaints');
        expect([bound.status, platform.status]).toEqual([200, 200]);
        expect(bound.text).not.toContain(complaintId);
        expect(platform.text).toContain(complaintId);
      });
      it.each(['cs', 'acc'] as const)('GET /admin/refund-cases/summary as %s of shop B counts shop B only (platform: every shop)', async (role) => {
        const A = await buildSide(t, 'A');
        const bound = await t.call(staffOf(role), 'GET', '/admin/refund-cases/summary');
        const onlyB = await t.call(w.platform[role], 'GET', '/admin/refund-cases/summary', { query: { shopId: w.B.shopId } });
        const all = await t.call(w.platform[role], 'GET', '/admin/refund-cases/summary');
        const asked = await t.call(staffOf(role), 'GET', '/admin/refund-cases/summary', { query: { shopId: A.shopId } });
        expect([bound.status, onlyB.status, all.status, asked.status]).toEqual([200, 200, 200, 200]);
        const strip = (r: Res) => JSON.stringify({ ...r.body.data, window: undefined, asOf: undefined });
        expect(strip(bound)).toEqual(strip(onlyB));
        expect(strip(asked)).toEqual(strip(onlyB)); // a requested foreign shopId is ignored
        expect(all.body.data.counts.total).toBeGreaterThan(bound.body.data.counts.total);
      });
      it('GET /admin/orders, /admin/rma, /orders and /rma as shop-bound staff of shop A: their own shop is listed (positive control)', async () => {
        const A = await buildSide(t, 'A');
        for (const path of ['/admin/orders', '/admin/rma', '/orders', '/rma']) {
          const res = await t.call(A.staff.cs, 'GET', path, { query: { pageSize: '100' } });
          expect({ path, status: res.status, ownShop: res.text.includes(A.shopId) }).toEqual({ path, status: 200, ownShop: true });
        }
      });
    });


    // ── N1 round 2: money desks (payouts, fee periods, refund obligations, settlements, finance reports) and the admin dashboard ──
    describe('money desks and dashboard (N1 round 2)', () => {
      const asked = (r: Res) => ({ status: r.status, code: r.body?.data?.code });

      it('GET /admin/payouts as ACCOUNTANT of shop B: only shop B payouts, the shopId asked for is ignored; platform ACCOUNTANT sees shop A', async () => {
        const A = await buildSide(t, 'A');
        const bound = await t.call(staffOf('acc'), 'GET', '/admin/payouts', { query: { pageSize: '100' } });
        const askedA = await t.call(staffOf('acc'), 'GET', '/admin/payouts', { query: { shopId: A.shopId, pageSize: '100' } });
        const platform = await t.call(w.platform.acc, 'GET', '/admin/payouts', { query: { shopId: A.shopId, pageSize: '100' } });
        expect([bound.status, askedA.status, platform.status]).toEqual([200, 200, 200]);
        for (const r of [bound, askedA]) {
          expect(r.text).not.toContain(A.sellerPayoutId);
          expect(r.text).toContain(w.B.sellerPayoutId);
        }
        expect(platform.text).toContain(A.sellerPayoutId);
      });

      it('GET /admin/finance/fee-periods and /shops/:shopId/fee-periods: bound ACCOUNTANT reads own shop only (foreign shopId = 404 like a ghost shop), platform reads any', async () => {
        const A = await buildSide(t, 'A');
        // SQL: a collected fee mark per shop
        await t.ins('platform_fee_period_marks', { shop_id: A.shopId, year_month: '2026-09', marked_at: new Date(), marked_by: w.admin.id, note: `mark ${A.sentinel}` });
        await t.ins('platform_fee_period_marks', { shop_id: w.B.shopId, year_month: '2026-09', marked_at: new Date(), marked_by: w.admin.id, note: 'mark of B' });
        const own = await t.call(staffOf('acc'), 'GET', '/admin/finance/fee-periods');
        expect(own.status).toBe(200);
        expect(own.text).toContain('mark of B');
        expect(own.text).not.toContain(A.shopId);
        expect(own.text).not.toContain(A.sentinel);
        const foreign = await t.call(staffOf('acc'), 'GET', '/admin/finance/fee-periods', { query: { shopId: A.shopId } });
        const ghost = await t.call(staffOf('acc'), 'GET', '/admin/finance/fee-periods', { query: { shopId: uuid() } });
        expect(asked(foreign)).toEqual(asked(ghost));
        expect([403, 404]).toContain(foreign.status);
        const platform = await t.call(w.platform.acc, 'GET', `/admin/finance/shops/${A.shopId}/fee-periods`);
        expect(platform.status).toBe(200);
        expect(platform.text).toContain(A.shopId);
      });

      it('POST mark-collected / approve / reject of a foreign shop answer exactly like a ghost id (no existence oracle), nothing is written', async () => {
        const A = await buildSide(t, 'A');
        const acc = staffOf('acc');
        const cases: Array<[string, string, string, unknown]> = [
          ['POST', `/admin/payouts/${A.sellerPayoutId}/approve`, `/admin/payouts/${uuid()}/approve`, undefined],
          ['POST', `/admin/payouts/${A.sellerPayoutId}/reject`, `/admin/payouts/${uuid()}/reject`, { reason: 'probe' }],
          ['POST', `/admin/finance/shops/${A.shopId}/fee-periods/2026-10/mark-collected`, `/admin/finance/shops/${uuid()}/fee-periods/2026-10/mark-collected`, {}],
        ];
        for (const [method, real, ghost, body] of cases) {
          const r = await t.call(acc, method, real, { body });
          const g = await t.call(acc, method, ghost, { body });
          expect({ real, ...errShape(r) }).toEqual({ real, ...errShape({ ...g, text: g.text }) });
        }
        expect((await t.ds.query('SELECT status FROM seller_payouts WHERE id=$1', [A.sellerPayoutId]))[0].status).toBe('PENDING');
        expect(await t.ds.query('SELECT 1 FROM platform_fee_period_marks WHERE shop_id=$1', [A.shopId])).toHaveLength(0);
      });

      it('refund obligations: list shows only shop B for the bound ACCOUNTANT (total and page too), every shop for platform; detail of a foreign one is 404', async () => {
        const A = await buildSide(t, 'A');
        await obligationOn(t, A);
        await obligationOn(t, w.B);
        const bound = await t.call(staffOf('acc'), 'GET', '/admin/orders/refund-obligations', { query: { pageSize: '100' } });
        const platform = await t.call(w.platform.acc, 'GET', '/admin/orders/refund-obligations', { query: { pageSize: '100' } });
        expect([bound.status, platform.status]).toEqual([200, 200]);
        expect(bound.text).not.toContain(A.paidOrderId);
        expect(bound.text).not.toContain(A.shopId);
        expect(bound.text).toContain(w.B.paidOrderId);
        expect(platform.text).toContain(A.paidOrderId);
        expect(platform.text).toContain(w.B.paidOrderId);
        const ids = (r: Res) => (r.body.data.items ?? r.body.data).map((x: { shopId: string }) => x.shopId);
        expect(new Set(ids(bound))).toEqual(new Set([w.B.shopId]));
        expect(bound.body.meta?.total ?? bound.body.data.meta?.total).toBeLessThan(platform.body.meta?.total ?? platform.body.data.meta?.total);
        const foreign = await t.call(staffOf('acc'), 'GET', `/admin/orders/refund-obligations/${A.paidOrderId}`);
        const ghost = await t.call(staffOf('acc'), 'GET', `/admin/orders/refund-obligations/${uuid()}`);
        expect(asked(foreign)).toEqual(asked(ghost));
        expect(foreign.status).toBe(404);
        expect((await t.call(staffOf('acc'), 'GET', `/admin/orders/refund-obligations/${w.B.paidOrderId}`)).status).toBe(200);
      });

      it('GET /admin/settlements: bound ACCOUNTANT sees its own shop settlements only (shopId asked for is ignored), platform sees every shop', async () => {
        const A = await buildSide(t, 'A');
        const C = await buildSide(t, 'B');
        // SQL: one pending settlement per shop (unique per order)
        const sA = await t.ins('seller_settlements', { shop_id: A.shopId, order_id: A.deliveredOrderId, amount: '100.00', currency: 'TWD', status: 'PENDING_RECONCILE' });
        const sC = await t.ins('seller_settlements', { shop_id: C.shopId, order_id: C.deliveredOrderId, amount: '100.00', currency: 'TWD', status: 'PENDING_RECONCILE' });
        const bound = await t.call(C.staff.acc, 'GET', '/admin/settlements', { query: { pageSize: '100' } });
        const askedA = await t.call(C.staff.acc, 'GET', '/admin/settlements', { query: { shopId: A.shopId, pageSize: '100' } });
        const platform = await t.call(w.platform.acc, 'GET', '/admin/settlements', { query: { pageSize: '100' } });
        expect([bound.status, askedA.status, platform.status]).toEqual([200, 200, 200]);
        for (const r of [bound, askedA]) {
          expect(r.text).not.toContain(sA);
          expect(r.text).not.toContain(A.shopId);
          expect(r.text).toContain(sC);
        }
        expect(platform.text).toContain(sA);
        expect(platform.text).toContain(sC);
      });

      it('GET /finance/transactions as ACCOUNTANT of shop B: orders and payouts of shop B only, the shopId asked for is ignored; platform sees shop A', async () => {
        const A = await buildSide(t, 'A');
        const bound = await t.call(staffOf('acc'), 'GET', '/finance/transactions', { query: { pageSize: '100' } });
        const askedA = await t.call(staffOf('acc'), 'GET', '/finance/transactions', { query: { shopId: A.shopId, pageSize: '100' } });
        const platform = await t.call(w.platform.acc, 'GET', '/finance/transactions', { query: { shopId: A.shopId, pageSize: '100' } });
        const shopView = await t.call(staffOf('acc'), 'GET', '/finance/transactions', { query: { view: 'shop', shopId: A.shopId, pageSize: '100' } });
        expect([bound.status, askedA.status, platform.status, shopView.status]).toEqual([200, 200, 200, 200]);
        for (const r of [bound, askedA, shopView]) {
          expect(r.text).not.toContain(A.shopId);
          expect(r.text).not.toContain(A.sentinel);
          expect(r.text).toContain(w.B.shopId);
        }
        expect(platform.text).toContain(A.shopId);
      });

      // ── admin dashboard: bound staff get the numbers of their own shop, platform staff the whole marketplace ──
      describe('admin dashboard', () => {
        // Two fresh shops X and Y (the shared side B is used by other tests and would blur exact numbers).
        const money = async (side: SideWorld) => {
          // SQL: the delivered order (subtotal 100.00) is sales eligible now: it counts in GMV and top shops
          await t.ds.query(`UPDATE orders SET sales_eligible_at = now() WHERE id = $1`, [side.deliveredOrderId]);
          // SQL: one pending settlement for the delivered order
          await t.ins('seller_settlements', { shop_id: side.shopId, order_id: side.deliveredOrderId, amount: '100.00', currency: 'TWD', status: 'PENDING_RECONCILE' });
        };
        const d = (r: Res) => r.body.data;

        it('GET /admin/dashboard (queues + snapshot): exact numbers of the own shop for CS / ACCOUNTANT / WAREHOUSE bound to it; platform CS sees more', async () => {
          const X = await buildSide(t, 'A');
          const Y = await buildSide(t, 'B');
          await money(X);
          await money(Y);
          const q = { sections: 'queues,snapshot' };
          const cs = await t.call(X.staff.cs, 'GET', '/admin/dashboard', { query: q });
          const acc = await t.call(X.staff.acc, 'GET', '/admin/dashboard', { query: q });
          const wh = await t.call(X.staff.wh, 'GET', '/admin/dashboard', { query: q });
          const platform = await t.call(w.platform.cs, 'GET', '/admin/dashboard', { query: q });
          expect([cs.status, acc.status, wh.status, platform.status]).toEqual([200, 200, 200, 200]);
          // X: 3 orders created now (PENDING, PAID, DELIVERED), inbox = the PAID one, one REQUESTED RMA
          expect(d(cs).snapshot).toMatchObject({ ordersToday: 3, ordersThisWeek: 3 });
          expect(d(wh).snapshot).toMatchObject({ ordersToday: 3, ordersThisWeek: 3 });
          expect(d(cs).queues.ordersPending.count).toBe(1);
          expect(d(cs).queues.rmaPending.count).toBe(1);
          expect(d(wh).queues.rmaPending.count).toBe(1);
          // ACCOUNTANT: settlements, seller payouts and GMV of X only
          expect(d(acc).queues.settlementsPendingReconcile).toMatchObject({ count: 1, amount: '100.00' });
          expect(d(acc).queues.sellerPayoutsPending.count).toBe(1);
          expect(d(acc).snapshot).toMatchObject({ ordersToday: 3, gmvPlatformTotal: '100.00', gmvDeliveredThisMonth: '100.00', gmvIncurredThisMonth: '100.00' });
          // platform staff: the whole marketplace (at least X and Y: 6 orders today)
          expect(d(platform).snapshot.ordersToday).toBeGreaterThanOrEqual(6);
          expect(d(platform).queues.ordersPending.count).toBeGreaterThanOrEqual(2);
          expect(d(platform).queues.rmaPending.count).toBeGreaterThanOrEqual(2);
        });

        it('GET /admin/dashboard as platform ACCOUNTANT: settlements / payouts / GMV cover both shops', async () => {
          const X = await buildSide(t, 'A');
          const Y = await buildSide(t, 'B');
          await money(X);
          await money(Y);
          const res = await t.call(w.platform.acc, 'GET', '/admin/dashboard', { query: { sections: 'queues,snapshot' } });
          expect(res.status).toBe(200);
          expect(d(res).queues.settlementsPendingReconcile.count).toBeGreaterThanOrEqual(2);
          expect(d(res).queues.sellerPayoutsPending.count).toBeGreaterThanOrEqual(2);
          expect(Number(d(res).snapshot.gmvPlatformTotal)).toBeGreaterThanOrEqual(200);
        });

        it('top-shops / gmv-chart / orders-chart / order-status: the bound CS sees its own shop only, platform CS sees every shop', async () => {
          const X = await buildSide(t, 'A');
          const Y = await buildSide(t, 'B');
          await money(X);
          await money(Y);
          for (const who of ['cs', 'wh', 'acc'] as const) {
            const top = await t.call(X.staff[who], 'GET', '/admin/dashboard/top-shops', { query: { limit: '50' } });
            expect(top.status).toBe(200);
            expect(d(top).items).toEqual([{ shopId: X.shopId, shopName: expect.any(String), revenue: '100.00', orderCount: 1 }]);
            expect(top.text).not.toContain(Y.shopId);
          }
          const gmv = await t.call(X.staff.cs, 'GET', '/admin/dashboard/gmv-chart', { query: { range: '7d' } });
          expect(d(gmv).current).toEqual([{ date: expect.any(String), gmv: '100.00', orderCount: 1 }]);
          const orders = await t.call(X.staff.cs, 'GET', '/admin/dashboard/orders-chart', { query: { range: '7d' } });
          expect(d(orders).current.reduce((a: number, r: { count: number }) => a + r.count, 0)).toBe(3);
          const status = await t.call(X.staff.cs, 'GET', '/admin/dashboard/order-status', { query: { range: '7d' } });
          expect(Object.fromEntries(d(status).distribution.map((r: { status: string; count: number }) => [r.status, r.count]))).toEqual({ PENDING: 1, PAID: 1, DELIVERED: 1 });

          const pTop = await t.call(w.platform.cs, 'GET', '/admin/dashboard/top-shops', { query: { limit: '50' } });
          expect(pTop.status).toBe(200);
          const shops = d(pTop).items.map((i: { shopId: string }) => i.shopId);
          expect(shops).toEqual(expect.arrayContaining([X.shopId, Y.shopId]));
          const pGmv = await t.call(w.platform.cs, 'GET', '/admin/dashboard/gmv-chart', { query: { range: '7d' } });
          expect(Number(d(pGmv).current.reduce((a: number, r: { gmv: string }) => a + Number(r.gmv), 0))).toBeGreaterThanOrEqual(200);
          const pStatus = await t.call(w.platform.cs, 'GET', '/admin/dashboard/order-status', { query: { range: '7d' } });
          expect(d(pStatus).distribution.reduce((a: number, r: { count: number }) => a + r.count, 0)).toBeGreaterThanOrEqual(6);
        });

        it('ADMIN and SUPER_ADMIN with a users.shop_id still get the platform-wide dashboard', async () => {
          const X = await buildSide(t, 'A');
          const Y = await buildSide(t, 'B');
          await money(X);
          await money(Y);
          const adminOnAShop = await t.mkUser({ roles: ['ADMIN'], shopId: X.shopId });
          const top = await t.call(adminOnAShop, 'GET', '/admin/dashboard/top-shops', { query: { limit: '50' } });
          expect(d(top).items.map((i: { shopId: string }) => i.shopId)).toEqual(expect.arrayContaining([X.shopId, Y.shopId]));
        });
      });
    });

    // Positive controls: the same staff still works on ITS OWN shop, and platform staff (no shop) on any shop.
    describe.each([
      ['GET /orders/:orderId', ['wh', 'cs', 'acc']], ['GET /rma/:rmaId', ['wh', 'cs']], ['GET /inventory/transfers/:transferId', ['wh']],
      ['POST /inventory/slips/:slipId/approve', ['wh']], ['POST /inventory/slips/:slipId/reject', ['wh']],
      ['POST /inventory/transfers/:transferId/approve', ['wh']], ['POST /inventory/transfers/:transferId/cancel', ['wh']],
      ['POST /rma/:rmaId/approve', ['wh', 'cs']], ['POST /rma/:rmaId/reject', ['cs']], ['POST /rma/:rmaId/return-received', ['wh']],
      ['POST /rma/:rmaId/accept-return', ['cs']], ['POST /rma/:rmaId/reject-return', ['cs']],
      ['POST /rma/:rmaId/goods-return-shipped', ['wh']], ['POST /rma/:rmaId/goods-return-tracking', ['cs']], ['POST /rma/:rmaId/refund-sent', ['cs']],
      ['POST /inventory/transfers/:transferId/receive', ['wh']],
      // N1 round 2 (money): the accountant of the shop works on its own shop's payouts / fee periods / refund obligations; platform accountant on any shop
      ['GET /admin/payouts/:payoutId', ['acc']], ['POST /admin/payouts/:payoutId/approve', ['acc']], ['POST /admin/payouts/:payoutId/reject', ['acc']],
      ['GET /admin/finance/shops/:shopId/fee-periods', ['acc']], ['POST /admin/finance/shops/:shopId/fee-periods/:yearMonth/mark-collected', ['acc']],
      ['GET /admin/orders/refund-obligations/:id', ['acc']],
    ] as const)('positive %s', (key, who) => {
      const c = byKey(key);
      const served = (status: number, mode: IdorCase['ownerMode']) =>
        mode === 'ok' ? status >= 200 && status < 300 : ![401, 403, 404].includes(status) && status < 500;
      it.each(who)('%s bound to the SAME shop is served', async (role) => {
        const { res } = await run(key, (A) => A.staff[role]);
        expect({ key, role, status: res.status, ok: served(res.status, c.ownerMode) }).toEqual({ key, role, status: res.status, ok: true });
      });
      it.each(who)('%s PLATFORM staff (no shop) is served on any shop', async (role) => {
        const { res } = await run(key, w.platform[role]);
        expect({ key, role, status: res.status, ok: served(res.status, c.ownerMode) }).toEqual({ key, role, status: res.status, ok: true });
      });
    });

    it('platform CS reads a customer of any shop (positive control for /cs/customers)', async () => {
      const { res } = await run('GET /cs/customers/:userId', w.platform.cs);
      expect(res.status).toBe(200);
    });

    it('the read of a SLIP and of a transfer are both confined (the service is now consistent)', async () => {
      expect((await run('GET /inventory/slips/:slipId', staffOf('wh'))).res.status).toBe(404);
      expect([403, 404]).toContain((await run('GET /inventory/transfers/:transferId', staffOf('wh'))).res.status);
    });
  });

  describe('completeness: every route with an id in its path is covered or excused', () => {
    const routes = loadRouteTable();
    const withParams = routes.filter((r) => r.params.length > 0);
    const caseKeys = new Set(IDOR_CASES.map((c) => c.key));

    it('each case key is a real route (no stale rows)', () => {
      const real = new Set(routes.map((r) => r.key));
      expect(IDOR_CASES.map((c) => c.key).filter((k) => !real.has(k))).toEqual([]);
    });

    it('each id route is in the case table or excused with a reason', () => {
      const unclassified = withParams
        .filter((r) => !caseKeys.has(r.key) && !NOT_COVERED.some(([m]) => m(r.key)))
        .filter((r) => guardAllows(r, [UserRole.BUYER]) || guardAllows(r, [UserRole.SELLER]) || !r.permissions.length)
        .map((r) => r.key);
      expect(unclassified).toEqual([]);
    });

    it('prints the coverage numbers (so the report quotes real figures)', () => {
      const excused = withParams.filter((r) => !caseKeys.has(r.key));
      // eslint-disable-next-line no-console
      const staffOnly = excused.filter((r) => !NOT_COVERED.some(([m]) => m(r.key)) && r.permissions.length > 0);
      console.info(`ID ROUTES total=${withParams.length} in case table=${withParams.filter((r) => caseKeys.has(r.key)).length} excused=${excused.length} (staff-only=${staffOnly.length}: ${STAFF_ONLY_REASON})`);
      expect(withParams.length).toBeGreaterThan(150);
    });
  });
});
