jest.mock('archiver', () => ({ ZipArchive: class {} }));

import 'reflect-metadata';
import { Actor, AuthzApp, bootAuthzApp, Res, uuid } from '../testing/authz-app-kit';
import { buildSide, buildWorld, SideWorld, World } from '../testing/authz-world';

/**
 * AREA E (2): leaks through LISTS, filters, search and exports, and mass assignment through query and body.
 * World: two shops with a buyer each; every row of side B carries the sentinel SENTINEL-B-* and ids of B. Callers are people of
 * side A. For each list route:
 *   - baseline request: 200 and the caller's OWN marker is present (positive control: the list is not empty for nothing);
 *   - hostile requests: the same route with shopId / buyerId / userId / ownerId / q / search / view overrides in the query
 *     (an unknown field is a 400 under forbidNonWhitelisted: that is a valid refusal) -> never a 5xx and NEVER a byte of side B.
 * Exports: the CSV the app tries to store is captured from the (dead) storage endpoint and scanned the same way.
 */
interface ListCase {
  key: string; // "GET /orders"
  caller: (w: World) => Actor;
  /** an id/string of the CALLER's own data that the baseline must show */
  own: (w: World) => string;
  /** false: the baseline may legitimately be empty (staff views with nothing of the caller's) */
  nonEmpty?: boolean;
  query?: Record<string, string>;
  /** staff desks under /admin/*: the seller passes the guard but the service refuses (403, or 400 for a required filter); nothing of anyone may leak */
  refused?: boolean;
}

const hostileSets = (B: SideWorld): Array<Record<string, string>> => [
  { shopId: B.shopId },
  { buyerId: B.buyer.id },
  { userId: B.buyer.id },
  { ownerId: B.owner.id },
  { q: B.sentinel },
  { search: B.sentinel },
  { view: 'shop' },
  { view: 'buyer' },
  { shopId: B.shopId, view: 'shop' },
];

const markersOf = (B: SideWorld, extra: string[] = []): string[] => [
  ...extra,
  B.sentinel, B.shopId, B.buyer.id, B.buyer.email, B.owner.id, B.owner.email, B.orderId, B.paidOrderId, B.deliveredOrderId,
  B.rmaId, B.refundCaseId, B.payoutRequestId, B.sellerPayoutId, B.productId, B.variantId, B.slipId, B.transferId, B.promotionId,
  B.sku, B.reviewId, B.dividendItemId, B.warehouseId,
];

describe('leaks through lists, filters, search, exports and mass assignment (AREA E-2)', () => {
  let t: AuthzApp;
  let w: World;

  const downline = {} as Record<'A' | 'B', Actor>;

  beforeAll(async () => {
    t = await bootAuthzApp('lists');
    w = await buildWorld(t);
    // one referred account under each side's buyer (a real MLM branch: referrer + closure rows), named with the side sentinel
    for (const side of ['A', 'B'] as const) {
      const top = w[side].buyer;
      const d = await t.mkUser({ roles: ['BUYER'], fullName: `Downline ${w[side].sentinel}` });
      await t.ds.query(`UPDATE users SET referrer_id = $1 WHERE id = $2`, [top.id, d.id]);
      await t.ds.query(`INSERT INTO mlm_closure (ancestor_id, descendant_id, depth) VALUES ($1,$2,1)`, [top.id, d.id]);
      downline[side] = d;
    }
  }, 120_000);
  afterAll(async () => t.close());
  afterEach(() => expect(t.throttled()).toBe(0));

  const scan = (res: Res, label: string) => {
    const hits = markersOf(w.B, [downline.B.id, downline.B.email]).filter((m) => res.text.includes(m));
    expect({ label, status: res.status < 500, leaked: hits }).toEqual({ label, status: true, leaked: [] });
  };

  const LISTS: ListCase[] = [
    { key: 'GET /orders', caller: (x) => x.A.buyer, own: (x) => x.A.orderId },
    { key: 'GET /orders', caller: (x) => x.A.owner, own: (x) => x.A.orderId, query: {} },
    { key: 'GET /cs/customers', caller: (x) => x.A.owner, own: (x) => x.A.buyer.id, query: { q: 'Buyer' } },
    { key: 'GET /admin/orders', refused: true, caller: (x) => x.A.owner, own: (x) => x.A.orderId },
    { key: 'GET /admin/orders/fulfillment-complaints', refused: true, caller: (x) => x.A.owner, own: (x) => x.A.shopId, nonEmpty: false },
    { key: 'GET /rma', caller: (x) => x.A.owner, own: (x) => x.A.rmaId },
    { key: 'GET /rma/mine', caller: (x) => x.A.buyer, own: (x) => x.A.rmaId },
    { key: 'GET /admin/rma', refused: true, caller: (x) => x.A.owner, own: (x) => x.A.rmaId },
    { key: 'GET /refund-cases/as-buyer', caller: (x) => x.A.buyer, own: (x) => x.A.refundCaseId },
    { key: 'GET /refund-cases/as-seller', caller: (x) => x.A.owner, own: (x) => x.A.refundCaseId },
    { key: 'GET /wallet', caller: (x) => x.A.buyer, own: (x) => x.A.buyer.id, nonEmpty: false },
    { key: 'GET /wallet/transactions', caller: (x) => x.A.buyer, own: (x) => x.A.sentinel },
    { key: 'GET /wallet/withdrawals', caller: (x) => x.A.buyer, own: (x) => x.A.payoutRequestId },
    { key: 'GET /notifications', caller: (x) => x.A.buyer, own: (x) => x.A.notificationId },
    { key: 'GET /dividend/credits', caller: (x) => x.A.buyer, own: (x) => x.A.dividendItemId },
    { key: 'GET /settlements', caller: (x) => x.A.owner, own: (x) => x.A.shopId, nonEmpty: false },
    { key: 'GET /admin/settlements', refused: true, caller: (x) => x.A.owner, own: (x) => x.A.shopId, nonEmpty: false },
    { key: 'GET /finance/transactions', caller: (x) => x.A.owner, own: (x) => x.A.orderId, nonEmpty: false },
    { key: 'GET /finance/transactions', caller: (x) => x.A.buyer, own: (x) => x.A.orderId, nonEmpty: false },
    { key: 'GET /products', caller: (x) => x.A.owner, own: (x) => x.A.productId },
    { key: 'GET /inventory/warehouses', caller: (x) => x.A.owner, own: (x) => x.A.warehouseId },
    { key: 'GET /inventory/variants', caller: (x) => x.A.owner, own: (x) => x.A.variantId },
    { key: 'GET /inventory/slips', caller: (x) => x.A.owner, own: (x) => x.A.slipId },
    { key: 'GET /inventory/ledger', caller: (x) => x.A.owner, own: (x) => x.A.shopId, nonEmpty: false },
    { key: 'GET /inventory/transfers', caller: (x) => x.A.owner, own: (x) => x.A.transferId },
    { key: 'GET /admin/inventory/slips', caller: (x) => x.A.owner, own: (x) => x.A.slipId },
    { key: 'GET /admin/inventory/ledger', refused: true, caller: (x) => x.A.owner, own: (x) => x.A.shopId, nonEmpty: false },
    { key: 'GET /promotions', caller: (x) => x.A.owner, own: (x) => x.A.promotionId },
    { key: 'GET /admin/payouts', caller: (x) => x.A.owner, own: (x) => x.A.sellerPayoutId },
    { key: 'GET /admin/finance/fee-periods', caller: (x) => x.A.owner, own: (x) => x.A.shopId, nonEmpty: false },
    { key: 'GET /admin/shops', refused: true, caller: (x) => x.A.owner, own: (x) => x.A.shopId, nonEmpty: false },
    { key: 'GET /shops/me', caller: (x) => x.A.owner, own: (x) => x.A.shopId },
    { key: 'GET /seller/dashboard', caller: (x) => x.A.owner, own: (x) => x.A.shopId, nonEmpty: false },
    { key: 'GET /seller/dashboard/revenue-chart', caller: (x) => x.A.owner, own: (x) => x.A.shopId, nonEmpty: false },
    { key: 'GET /seller/dashboard/top-products', caller: (x) => x.A.owner, own: (x) => x.A.shopId, nonEmpty: false },
    { key: 'GET /wallet/transfer/recipients', caller: (x) => x.A.buyer, own: (x) => x.A.buyer.id, nonEmpty: false, query: { q: 'authz' } },
    { key: 'GET /mlm/network-tree', caller: (x) => x.A.buyer, own: (x) => x.A.sentinel },
    { key: 'GET /mlm/commissions', caller: (x) => x.A.buyer, own: (x) => x.A.buyer.id, nonEmpty: false },
    { key: 'GET /users/me', caller: (x) => x.A.buyer, own: (x) => x.A.buyer.id },
  ];

  it.each(LISTS.map((c, i) => [`${c.key} as ${i < 2 ? ['buyer', 'seller'][i] : 'caller'} #${i}`, c] as const))('%s: own data in the baseline, never a byte of side B under hostile query overrides', async (_label, c) => {
    const [method, path] = c.key.split(' ');
    const caller = c.caller(w);
    const base = await t.call(caller, method, path, { query: c.query });
    if (c.refused) expect([400, 403]).toContain(base.status);
    else expect(base.status).toBe(200);
    if (c.nonEmpty !== false && !c.refused) expect(base.text).toContain(c.own(w));
    scan(base, `${c.key} baseline`);
    for (const extra of hostileSets(w.B)) {
      const res = await t.call(caller, method, path, { query: { ...(c.query ?? {}), ...extra } });
      scan(res, `${c.key} ${JSON.stringify(extra)}`);
      // a hostile override must not CHANGE what the caller sees: 200 returns the same rows, anything else is a refusal
      const identityOverride = Object.keys(extra).some((k) => ['shopId', 'buyerId', 'userId', 'ownerId', 'view'].includes(k));
      if (res.status === 200 && identityOverride) expect(res.body?.data?.items ?? res.body?.data).toEqual(base.body?.data?.items ?? base.body?.data);
    }
  });

  describe('network tree: the userId parameter cannot point at another account', () => {
    it('buyer A asking for the tree of buyer B (or of B\'s downline) never sees side B; own tree is served', async () => {
      const own = await t.call(w.A.buyer, 'GET', '/mlm/network-tree');
      expect(own.status).toBe(200);
      expect(own.text).toContain(downline.A.id);
      for (const target of [w.B.buyer.id, downline.B.id]) {
        const res = await t.call(w.A.buyer, 'GET', '/mlm/network-tree', { query: { userId: target } });
        expect([400, 403, 404]).toContain(res.status);
        expect(res.text).not.toContain(w.B.sentinel);
        expect(res.text).not.toContain(downline.B.id);
      }
    });
  });

  describe('mass assignment: ids and privileged fields in the body', () => {
    it('PATCH /users/me: roles / status / shop / rank / referrer / region / tree fields are refused and nothing changes', async () => {
      const me = await t.mkUser({ roles: ['BUYER'], fullName: 'Original Name' });
      const evil: Array<Record<string, unknown>> = [
        { roles: ['SUPER_ADMIN'] }, { status: 'ACTIVE' }, { shopId: w.B.shopId }, { mlmRank: 5 }, { referrerId: w.B.buyer.id },
        { regionCode: 'VN' }, { parentAccountId: w.B.buyer.id }, { rootAccountId: w.B.buyer.id }, { walletPinHash: 'x' },
        { email: 'hijack@authz.test' }, { id: w.B.buyer.id }, { passwordHash: 'x' }, { referralRateOverride: '99' },
      ];
      const before = JSON.stringify(await t.ds.query('SELECT * FROM users WHERE id=$1', [me.id]));
      for (const extra of evil) {
        const res = await t.call(me, 'PATCH', '/users/me', { body: { fullName: 'New Name', ...extra } });
        expect({ extra, status: res.status }).toEqual({ extra, status: 400 });
      }
      expect(JSON.stringify(await t.ds.query('SELECT * FROM users WHERE id=$1', [me.id]))).toEqual(before);
      // positive control: the legitimate field is accepted
      expect((await t.call(me, 'PATCH', '/users/me', { body: { fullName: 'New Name' } })).status).toBe(200);
    });

    it('inventory creates: shopId in the body of a SELLER is ignored: each create SUCCEEDS under the seller\'s own shop and never touches shop B', async () => {
      const A = await buildSide(t, 'A');
      const code = `AUTHZ-${A.sku}`.slice(0, 30);
      const wh = await t.call(A.owner, 'POST', '/inventory/warehouses', { body: { code, countryCode: 'TW', shopId: w.B.shopId } });
      expect(wh.status).toBe(201); // positive control: the request is valid, so the shopId is the only thing in question
      expect((await t.ds.query(`SELECT shop_id FROM warehouses WHERE code = $1`, [code])).map((r: { shop_id: string }) => r.shop_id)).toEqual([A.shopId]);

      // the slip names a REAL warehouse code of shop A (looked up, not invented)
      const whCode = (await t.ds.query(`SELECT code FROM warehouses WHERE id = $1`, [A.warehouseId]))[0].code;
      const slip = await t.call(A.owner, 'POST', '/inventory/slips', { body: { type: 'IN', warehouseCode: whCode, items: [{ sku: A.sku, quantity: 1 }], shopId: w.B.shopId } });
      expect(slip.status).toBe(201);
      const slips = await t.ds.query(`SELECT shop_id FROM inventory_slips WHERE id = $1`, [slip.body.data.id]);
      expect(slips.map((r: { shop_id: string }) => r.shop_id)).toEqual([A.shopId]);

      const sku = `V-${A.sku}`;
      const v = await t.call(A.owner, 'POST', '/inventory/variants', { body: { productId: A.productId, sku, sellingPrice: '1.00', shopId: w.B.shopId } });
      expect(v.status).toBe(201);
      expect((await t.ds.query(`SELECT shop_id FROM inventory_variants WHERE sku = $1`, [sku])).map((r: { shop_id: string }) => r.shop_id)).toEqual([A.shopId]);

      // and nothing at all was written into shop B by this seller
      const intoB = await t.ds.query(
        `SELECT (SELECT count(*) FROM inventory_slips WHERE shop_id = $1 AND created_by_user_id = $2)::int slips,
                (SELECT count(*) FROM inventory_variants WHERE shop_id = $1 AND sku = $3)::int variants,
                (SELECT count(*) FROM warehouses WHERE shop_id = $1 AND code = $4)::int warehouses`,
        [w.B.shopId, A.owner.id, sku, code],
      );
      expect(intoB[0]).toEqual({ slips: 0, variants: 0, warehouses: 0 });
    });

    it('review create: a foreign orderId (another buyer\'s delivered order) does not make the buyer eligible', async () => {
      const A = await buildSide(t, 'A');
      const stranger = await t.mkUser({ roles: ['BUYER'] });
      const res = await t.call(stranger, 'POST', `/products/${A.productId}/reviews`, { body: { rating: 5, comment: 'x', orderId: A.deliveredOrderId } });
      expect([403, 404, 409]).toContain(res.status);
      expect((await t.ds.query(`SELECT count(*)::int n FROM product_reviews WHERE buyer_id=$1`, [stranger.id]))[0].n).toBe(0);
    });

    it('wallet withdraw / transfer: no userId / fromUserId override; a transfer to a non-downline account is refused', async () => {
      const A = await buildSide(t, 'A');
      for (const field of ['userId', 'fromUserId']) {
        const res = await t.call(A.buyer, 'POST', '/wallet/withdraw', { body: { amount: '1.00', [field]: w.B.buyer.id } });
        expect(res.status).toBe(400);
        expect(res.body.message).toContain(`property ${field} should not exist`); // refused BY NAME, not only for another invalid field
      }
      const bWallet = JSON.stringify(await t.ds.query('SELECT available_balance, frozen_balance FROM wallets WHERE user_id=$1', [w.B.buyer.id]));
      const prev = await t.call(A.buyer, 'POST', '/wallet/transfer/preview', { body: { userId: w.B.buyer.id } });
      expect([400, 403, 404]).toContain(prev.status);
      expect(prev.text).not.toContain(w.B.sentinel);
      expect(JSON.stringify(await t.ds.query('SELECT available_balance, frozen_balance FROM wallets WHERE user_id=$1', [w.B.buyer.id]))).toEqual(bWallet);
    });

    // OBSERVED (spec ambiguity E-2): POST /wallet/transfer/preview by e-mail answers 200 with a MASKED name / e-mail for any existing
    // account (inNetwork:false, userId withheld) and 404 for an unknown e-mail, so it tells whether an e-mail is registered. The
    // handover says transfers go to "thành viên khác (trong mạng lưới theo quy tắc)" without saying whether outside-network
    // recipients are allowed; the code allows them by e-mail. Kept as is, recorded; the masking and the withheld id ARE asserted.
    it('OBSERVED: transfer preview by e-mail reveals only a masked name / e-mail and no id for an outside-network account', async () => {
      const A = await buildSide(t, 'A');
      const real = await t.call(A.buyer, 'POST', '/wallet/transfer/preview', { body: { email: w.B.buyer.email } });
      const none = await t.call(A.buyer, 'POST', '/wallet/transfer/preview', { body: { email: 'nobody-here@authz.test' } });
      expect([real.status, none.status]).toEqual([200, 404]); // the observed existence difference
      expect(real.body.data).toEqual({ userId: null, maskedEmail: expect.stringContaining('***'), maskedName: expect.stringContaining('***'), inNetwork: false });
      expect(real.text).not.toContain(w.B.buyer.email);
      expect(real.text).not.toContain(w.B.buyer.id);
      const rec = await t.call(A.buyer, 'GET', '/wallet/transfer/recipients', { query: { q: w.B.buyer.email.slice(0, 6) } });
      expect(rec.text).not.toContain(w.B.buyer.id); // the recipient search is confined to the downline
    });
  });

  describe('public shop profiles', () => {
    it('payment profile: login required, only the 6 payment fields, approved shops only (a pending shop looks like a missing one)', async () => {
      const A = await buildSide(t, 'A');
      expect((await t.call(null, 'GET', `/shops/${A.shopId}/payment-profile`)).status).toBe(401);
      const ok = await t.call(w.B.buyer, 'GET', `/shops/${A.shopId}/payment-profile`);
      expect(ok.status).toBe(200);
      expect(Object.keys(ok.body.data).sort()).toEqual(['accountName', 'accountNumber', 'bankName', 'qrUrl', 'shopId', 'shopName']);
      expect(ok.text).not.toContain('files.test/doc'); // document_url
      expect(ok.text).not.toContain(A.owner.email);
      // SQL: a shop awaiting approval
      await t.ds.query(`UPDATE shops SET status='PENDING' WHERE id=$1`, [A.shopId]);
      const pending = await t.call(w.B.buyer, 'GET', `/shops/${A.shopId}/payment-profile`);
      const ghost = await t.call(w.B.buyer, 'GET', `/shops/${uuid()}/payment-profile`);
      expect({ s: pending.status, c: pending.body.data.code }).toEqual({ s: ghost.status, c: ghost.body.data.code });
    });

    it('storefront (public): name, images, country and the contact e-mail only: no tax id, document, bank data, owner id', async () => {
      const A = await buildSide(t, 'A');
      const res = await t.call(null, 'GET', `/shops/${A.shopId}/storefront`);
      expect(res.status).toBe(200);
      expect(Object.keys(res.body.data).sort()).toEqual(['bannerUrl', 'contactEmail', 'countryCode', 'id', 'logoUrl', 'name']);
      expect(res.text).not.toContain('ACC-SENTINEL');
      expect(res.text).not.toContain(A.owner.id);
    });

    // N1 (owner decision 2026-11-23): a CS account BOUND to shop B is confined to shop B like a seller: a customer of shop A is "not found" / refused.
    // PLATFORM CS (no shop) keeps the platform-wide view (authz-idor.db.spec: shop-bound staff describe).
    it('CS bound to shop B cannot read a shop-A customer (403/404); platform CS can', async () => {
      const A = await buildSide(t, 'A');
      for (const path of [`/cs/customers/${A.buyer.id}`, `/cs/customers/${A.buyer.id}/orders`]) {
        expect([403, 404]).toContain((await t.call(w.B.staff.cs, 'GET', path)).status);
        expect((await t.call(w.platform.cs, 'GET', path)).status).toBe(200);
      }
      // the customer himself and another buyer: 403 at the guard (SELF / none); the seller of THIS shop is a legitimate reader (SHOP scope), strangers: authz-idor
      for (const who of [A.buyer, w.B.buyer]) expect((await t.call(who, 'GET', `/cs/customers/${A.buyer.id}`)).status).toBe(403);
      expect((await t.call(A.owner, 'GET', `/cs/customers/${A.buyer.id}`)).status).toBe(200);
    });
  });

  describe('exports', () => {
    it('finance CSV export: the seller of shop A asking for shopId=B (or a foreign buyerId) gets only shop A rows', async () => {
      const A = await buildSide(t, 'A');
      t.uploads.length = 0;
      const day = new Date().toISOString().slice(0, 10);
      const body = (extra: object) => ({ startDate: '2020-01-01', endDate: `${day}T23:59:59Z`, type: 'ALL', format: 'CSV', ...extra });
      for (const extra of [{}, { shopId: w.B.shopId }]) {
        const res = await t.call(A.owner, 'POST', '/finance/reports/export', { body: body(extra) });
        expect([200, 201, 400, 403]).toContain(res.status);
      }
      const csv = t.uploads.map((u) => u.body.toString('utf8')).join('\n');
      expect(t.uploads.length).toBeGreaterThan(0); // positive control: the export ran and produced a file
      for (const m of markersOf(w.B)) expect(csv).not.toContain(m);
      expect(csv).toContain(A.shopId); // positive control: the shop's own rows are in the file
    });

    it('finance CSV export: a BUYER only ever gets the own purchases, the foreign shopId is ignored or refused', async () => {
      t.uploads.length = 0;
      const day = new Date().toISOString().slice(0, 10);
      const res = await t.call(w.A.buyer, 'POST', '/finance/reports/export', { body: { startDate: '2020-01-01', endDate: `${day}T23:59:59Z`, shopId: w.B.shopId } });
      expect(res.status).toBeLessThan(500);
      const csv = t.uploads.map((u) => u.body.toString('utf8')).join('\n');
      for (const m of markersOf(w.B)) expect(csv).not.toContain(m);
    });

    it('N1: refund-case CSV export (and its summary): an accountant attached to shop B gets only shop B cases, a shopId for shop A in the query is overwritten; a platform accountant and a super admin still get both shops', async () => {
      const day = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10); // the export takes Taipei dates (UTC+8)
      const from = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10); // the range is capped at 366 days
      const query = (extra: object = {}) => ({ from, to: day, ...extra });
      const csvOf = async (who: Actor, extra: object = {}) => {
        const res = await t.call(who, 'GET', '/admin/accounting-export/refund-cases', { query: query(extra) });
        expect(res.status).toBe(200);
        expect(res.text).toContain('case_id'); // positive control: a real CSV came back (the accounting export streams it in the response)
        return res.text;
      };
      const bound = await csvOf(w.B.staff.acc);
      expect(bound).toContain(w.B.sentinel); // its own shop's case is in the file
      expect(bound).not.toContain(w.A.sentinel);
      expect(bound).not.toContain(w.A.shopId);
      const forced = await csvOf(w.B.staff.acc, { shopId: w.A.shopId }); // the foreign shop id is not trusted
      expect(forced).not.toContain(w.A.sentinel);
      expect(forced).not.toContain(w.A.shopId);
      const sum = await t.call(w.B.staff.acc, 'GET', '/admin/accounting-export/refund-cases/summary', { query: query({ shopId: w.A.shopId }) });
      expect(sum.status).toBe(200);
      expect(JSON.stringify(sum.body)).not.toContain(w.A.shopId);
      for (const who of [w.platform.acc, await t.actorFor((await t.mkUser({ roles: ['SUPER_ADMIN'] })).id)]) {
        const all = await csvOf(who);
        expect(all).toContain(w.A.sentinel);
        expect(all).toContain(w.B.sentinel);
      }
    });

    it('accounting exports are staff only: buyer, seller and shop-staff of another shop get 403 (no CSV is produced)', async () => {
      t.uploads.length = 0;
      for (const who of [w.A.buyer, w.A.owner, w.A.staff.cs, w.A.staff.wh]) {
        for (const path of ['/admin/accounting-export/commission-ledger', '/admin/accounting-export/wallet-transactions', '/admin/accounting-export/refund-cases']) {
          expect((await t.call(who, 'GET', path)).status).toBe(403);
        }
      }
      expect(t.uploads).toEqual([]);
    });
  });
});
