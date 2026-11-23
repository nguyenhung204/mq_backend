jest.mock('archiver', () => ({ ZipArchive: class {} }));

import 'reflect-metadata';
import { AuthzApp, Actor, bootAuthzApp, errShape, Res, uuid } from '../testing/authz-app-kit';
import { IDOR_CASES, IdorCase, fill, ownerOf } from '../testing/authz-idor-cases';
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
 * Shop-bound STAFF (WAREHOUSE / CS / ACCOUNTANT with users.shop_id) are a separate, documented ambiguity, see the last describe.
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
  // Handover 5.2: "mỗi nhân viên thuộc MỘT shop"; database-design: staff belong to a shop through users.shop_id. The matrix gives
  // WAREHOUSE / CS / ACCOUNTANT scope ALL (owner decision: the matrix is right) and PLATFORM staff (no shop) legitimately work on
  // every shop. What the matrix cannot say is whether a staff member BOUND to a shop may write on another shop. The same service
  // already confines the READ of a slip to the staff's own shop (GET /inventory/slips/:id -> 404) but not its approve.
  // Reads are recorded as observed (ambiguous). WRITES are pinned `it.failing` as a DECISION NEEDED: admin-inventory.confinement.http.spec asserts
  // that WAREHOUSE (a PLATFORM account, no shop) is unconfined, which is right; it does not say what an account BOUND to a shop may do. If the
  // owner decides that bound staff are platform-wide too, delete the pins and turn them into OBSERVED rows like the reads.
  describe('shop-bound staff on another shop (E-1: DECISION NEEDED, not a confirmed bug)', () => {
    const byKey = (key: string) => IDOR_CASES.find((c) => c.key === key) as IdorCase;
    const staffOf = (role: 'wh' | 'cs' | 'acc') => w.B.staff[role];
    const run = async (key: string, who: Actor) => {
      const c = byKey(key);
      const A = await buildSide(t, 'A', c.side);
      await c.prep?.(t, A);
      return send(who, c, c.params(A), A);
    };

    // observed 2026-11-23 (flows: first run of this spec): reads that succeed for staff bound to ANOTHER shop
    it.each([
      ['GET /orders/:orderId', 'wh'], ['GET /orders/:orderId', 'cs'], ['GET /orders/:orderId', 'acc'],
      ['GET /rma/:rmaId', 'wh'], ['GET /rma/:rmaId', 'cs'], ['GET /inventory/transfers/:transferId', 'wh'],
    ] as const)('OBSERVED (ambiguous): %s as %s of shop B is served 200', async (key, role) => {
      expect((await run(key, staffOf(role))).status).toBe(200);
    });

    it('positive control: PLATFORM staff (no shop) approves a slip of any shop', async () => {
      expect((await run('POST /inventory/slips/:slipId/approve', w.platform.wh)).status).toBe(200);
    });

    it('OBSERVED: the read of a SLIP is confined to the staff shop today (404); a transfer read is not (200, above): the service is not consistent', async () => {
      expect((await run('GET /inventory/slips/:slipId', staffOf('wh'))).status).toBe(404);
    });

    // E-1 repro: warehouse staff of shop B, POST /inventory/slips/<slip of shop A>/approve -> 200 and A's stock moves. Expected 403/404.
    it.failing.each([
      ['POST /inventory/slips/:slipId/approve', 'wh'], ['POST /inventory/slips/:slipId/reject', 'wh'],
      ['POST /inventory/transfers/:transferId/approve', 'wh'], ['POST /inventory/transfers/:transferId/receive', 'wh'],
      ['POST /inventory/transfers/:transferId/cancel', 'wh'],
      ['POST /rma/:rmaId/approve', 'wh'], ['POST /rma/:rmaId/approve', 'cs'], ['POST /rma/:rmaId/reject', 'cs'],
      ['POST /rma/:rmaId/return-received', 'wh'], ['POST /rma/:rmaId/accept-return', 'cs'], ['POST /rma/:rmaId/reject-return', 'cs'],
      ['POST /rma/:rmaId/goods-return-shipped', 'wh'], ['POST /rma/:rmaId/goods-return-tracking', 'cs'], ['POST /rma/:rmaId/refund-sent', 'cs'],
    ] as const)('E-1 (decision needed) %s as %s of shop B must not act on shop A (403/404)', async (key, role) => {
      expect([403, 404]).toContain((await run(key, staffOf(role))).status);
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
