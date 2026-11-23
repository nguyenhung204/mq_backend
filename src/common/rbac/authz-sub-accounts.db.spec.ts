jest.mock('archiver', () => ({ ZipArchive: class {} }));

import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { PasswordService } from '../../modules/auth/password.service';
import { RedisService } from '../../infra/redis/redis.service';
import { SubAccountClaimExpiryJob } from '../../modules/sub-accounts/sub-account-claim-expiry.job';
import { Actor, AuthzApp, bootAuthzApp, Res } from '../testing/authz-app-kit';
import { buildSide, SideWorld } from '../testing/authz-world';

/**
 * AREA E (3)+(4): sub-accounts and country regions, over HTTP on the real app (no service is called directly except the hourly
 * expiry sweep, which is a cron and has no route). The service-level rules (race safety, counters, claim codes) are owned by the
 * sub-accounts.*.db.spec files; this spec adds the HTTP-visible rules and the permission side:
 *   - 100 children per account (101st refused), the hourly creation budget, nesting, tree and root views;
 *   - a child gets nothing from its parent: always a BUYER, no shop, cannot act on the parent's or a sibling's data;
 *   - one-time invite link (used / revoked / expired), pending -> claimed, declined, expired after 7 days (clock = `created_at`
 *     moved with SQL, noted `// SQL:`; the sweep reads the database clock);
 *   - the child's order is stamped with the child's region for ever and sits in the owner's tree.
 * The e-mailed codes are never visible to a client: the test replaces the stored HASH of the code with the hash of a known code
 * (same Redis record, same flow), then drives the public routes as a real person would.
 */
describe('sub-accounts and regions over HTTP (AREA E-3/E-4)', () => {
  let t: AuthzApp;
  let sa: Actor;
  const PW = 'Sup3r-secret-pw';
  const CODE = '123456';

  const email = (tag: string) => `${tag}-${randomUUID().slice(0, 8)}@sub.test`;
  const row = async (id: string) => (await t.ds.query('SELECT * FROM users WHERE id = $1', [id]))[0];
  const idOf = async (mail: string): Promise<string> => (await t.ds.query('SELECT id FROM users WHERE email = $1', [mail]))[0]?.id;

  const setting = (key: string, value: number) =>
    t.call(sa, 'PUT', `/admin/settings/${key}`, { body: { value, reason: 'authz test sets the budget' } });

  /** replace the stored hash of the code that was e-mailed with the hash of CODE (same record, same flow) */
  const planCode = async (kind: 'passwordResetOtp' | 'registerOtp', mail: string) => {
    const redis = t.get(RedisService);
    const { RedisKeys } = await import('../constants/redis-keys');
    const key = RedisKeys[kind](mail);
    const rec = await redis.getJson<Record<string, unknown>>(key);
    expect(rec).not.toBeNull();
    await redis.setJson(key, { ...rec, otpHash: await t.get(PasswordService).hash(CODE) }, 600);
  };

  const create = (owner: Actor, mail: string, extra: object = {}): Promise<Res> =>
    t.call(owner, 'POST', '/sub-accounts', { body: { email: mail, ...extra } });

  /** claim a reservation like the person at that address: forgot-password -> code -> password -> login */
  const claim = async (mail: string): Promise<Actor> => {
    expect((await t.call(null, 'POST', '/auth/forgot-password/request-otp', { body: { email: mail } })).status).toBe(200);
    await planCode('passwordResetOtp', mail);
    const reset = await t.call(null, 'POST', '/auth/forgot-password/reset', { body: { email: mail, code: CODE, newPassword: PW } });
    expect(reset.status).toBe(200);
    const login = await t.call(null, 'POST', '/auth/login', { body: { email: mail, password: PW } });
    expect(login.status).toBe(200);
    return t.actorFor(await idOf(mail));
  };

  beforeAll(async () => {
    t = await bootAuthzApp('subacc');
    sa = await t.mkUser({ roles: ['SUPER_ADMIN'] });
  }, 120_000);
  afterAll(async () => t.close());
  afterEach(() => expect(t.throttled()).toBe(0));

  it('an account may own 100 sub-accounts: 100 creations succeed over HTTP, the 101st is refused 409 SUB_ACCOUNT_LIMIT and writes nothing', async () => {
    expect((await setting('subAccountCreationsPerHour', 1000)).status).toBe(200); // the default budget (30 / hour) is tested below
    const root = await t.mkUser({ roles: ['BUYER'] });
    for (let i = 0; i < 100; i++) {
      const res = await create(root, email(`c${i}`));
      if (res.status !== 201) throw new Error(`creation ${i} -> ${res.status} ${res.text}`);
    }
    const over = await create(root, email('over'));
    expect({ status: over.status, code: over.body.data.code }).toEqual({ status: 409, code: 'SUB_ACCOUNT_LIMIT' });
    // SQL: independent count of the rows (the oracle is the table, not the counter column)
    const rows = await t.ds.query(`SELECT count(*)::int n, count(DISTINCT root_account_id)::int roots FROM users WHERE parent_account_id = $1`, [root.id]);
    expect(rows[0]).toEqual({ n: 100, roots: 1 });
    expect((await row(root.id)).sub_account_count).toBe(100);
    const closure = await t.ds.query(`SELECT count(*)::int n FROM mlm_closure WHERE ancestor_id = $1 AND depth = 1`, [root.id]);
    expect(closure[0].n).toBe(100);
    // the owner list is paged and complete
    const seen = new Set<string>();
    for (const page of [1, 2]) {
      const list = await t.call(root, 'GET', '/sub-accounts', { query: { page, pageSize: 50 } });
      expect(list.status).toBe(200);
      for (const it of list.body.data) seen.add(it.id);
    }
    expect(seen.size).toBe(100);
  }, 180_000);

  it('the creation budget is per actor and per hour (default 30): the 31st request of the hour is refused, a second owner is unaffected', async () => {
    expect((await setting('subAccountCreationsPerHour', 30)).status).toBe(200);
    const a = await t.mkUser({ roles: ['BUYER'] });
    const b = await t.mkUser({ roles: ['BUYER'] });
    for (let i = 0; i < 30; i++) expect((await create(a, email('b'))).status).toBe(201);
    const over = await create(a, email('b'));
    expect(over.status).toBeGreaterThanOrEqual(400);
    expect(over.status).not.toBe(201);
    expect((await row(a.id)).sub_account_count).toBe(30);
    expect((await create(b, email('b'))).status).toBe(201);
  }, 120_000);

  it('a new sub-account is PENDING_ACTIVATION (cannot log in, no token works) until the person claims it; then it is ACTIVE, a BUYER, in the owner tree', async () => {
    const root = await t.mkUser({ roles: ['BUYER'] });
    const mail = email('pend');
    const made = await create(root, mail);
    expect(made.status).toBe(201);
    expect(made.body.data).toMatchObject({ status: 'PENDING_ACTIVATION', parentAccountId: root.id, rootAccountId: root.id, depth: 1 });
    const id = made.body.data.id;
    const login = await t.call(null, 'POST', '/auth/login', { body: { email: mail, password: PW } });
    expect([400, 401, 403]).toContain(login.status);
    expect([401, 403]).toContain((await t.call(await t.actorFor(id), 'GET', '/users/me')).status);
    const child = await claim(mail);
    const me = await t.call(child, 'GET', '/users/me');
    expect(me.status).toBe(200);
    expect(me.body.data.roles).toEqual(['BUYER']);
    expect((await row(id))).toMatchObject({ status: 'ACTIVE', parent_account_id: root.id, root_account_id: root.id, referrer_id: root.id });
  });

  it('nesting: child -> grandchild -> great-grandchild; the admin tree shows all levels, the root view of the deepest is the top account, closure rows exact', async () => {
    const root = await t.mkUser({ roles: ['BUYER'] });
    const chain: Actor[] = [root];
    for (let i = 1; i <= 3; i++) {
      const mail = email(`n${i}`);
      const res = await create(chain[i - 1], mail);
      expect(res.status).toBe(201);
      expect(res.body.data.depth).toBe(i); // depth in the whole tree under the root
      chain.push(await claim(mail));
    }
    const tree = await t.call(sa, 'GET', `/admin/accounts/${root.id}/sub-accounts`);
    expect(tree.status).toBe(200);
    for (const a of chain.slice(1)) expect(tree.text).toContain(a.id);
    const rootOfDeepest = await t.call(sa, 'GET', `/admin/accounts/${chain[3].id}/root`);
    expect(rootOfDeepest.status).toBe(200);
    expect(rootOfDeepest.text).toContain(root.id);
    // SQL: closure oracle: the deepest account has exactly its 3 ancestors at depth 1..3, in the chain order
    const anc = await t.ds.query(`SELECT ancestor_id, depth FROM mlm_closure WHERE descendant_id = $1 AND depth > 0 ORDER BY depth`, [chain[3].id]);
    expect(anc.map((r: { ancestor_id: string }) => r.ancestor_id)).toEqual([chain[2].id, chain[1].id, chain[0].id]);
    expect((await row(chain[3].id)).root_account_id).toBe(root.id);
    // a non-staff caller cannot read the admin tree views
    for (const who of [root, chain[1]]) {
      expect((await t.call(who, 'GET', `/admin/accounts/${root.id}/sub-accounts`)).status).toBe(403);
      expect((await t.call(who, 'GET', `/admin/accounts/${chain[3].id}/root`)).status).toBe(403);
    }
  }, 120_000);

  describe('a child never gets more than the parent has, and nothing of the parent', () => {
    let A: SideWorld;
    let child: Actor;
    let sibling: Actor;
    beforeAll(async () => {
      A = await buildSide(t, 'A'); // the parent is the SELLER of shop A: shop, orders, products, wallet
      const m1 = email('kid');
      const m2 = email('sib');
      expect((await create(A.owner, m1)).status).toBe(201);
      expect((await create(A.owner, m2)).status).toBe(201);
      child = await claim(m1);
      sibling = await claim(m2);
    }, 60_000);

    it('the child is a plain BUYER with no shop, although the parent is a SELLER with a shop; no body field changes that', async () => {
      expect(await row(child.id)).toMatchObject({ roles: 'BUYER', shop_id: null, mlm_rank: 0 });
      for (const extra of [{ roles: ['SELLER'] }, { shopId: A.shopId }, { parentId: A.owner.id }, { rootAccountId: A.owner.id }, { status: 'ACTIVE' }, { mlmRank: 5 }]) {
        expect((await create(child, email('x'), extra)).status).toBe(400);
      }
    });

    it('seller and staff routes are closed to the child (403), the parent\'s shop data is not reachable (403/404)', async () => {
      const closed: Array<[string, string, object?]> = [
        ['GET', '/inventory/slips'], ['GET', '/inventory/warehouses'], ['POST', '/products', {}], ['GET', '/admin/orders'], ['GET', '/seller/dashboard/revenue-chart'],
        ['GET', '/promotions'], ['POST', `/inventory/slips/${A.slipId}/approve`, {}],
      ];
      for (const [m, p, body] of closed) expect({ p, status: (await t.call(child, m, p, { body })).status }).toEqual({ p, status: 403 });
      expect([403, 404]).toContain((await t.call(child, 'GET', '/shops/me')).status);
    });

    it('the parent\'s orders, RMA, wallet withdrawals and notifications are invisible to the child (404, no data)', async () => {
      for (const path of [`/orders/${A.orderId}`, `/rma/${A.rmaId}`, `/refund-cases/${A.refundCaseId}`, `/wallet/withdrawals/${A.payoutRequestId}`, `/dividend/credits/${A.dividendItemId}`]) {
        const res = await t.call(child, 'GET', path);
        expect({ path, status: res.status, leak: res.text.includes(A.sentinel) }).toEqual({ path, status: expect.any(Number), leak: false });
        expect([403, 404]).toContain(res.status);
      }
      const list = await t.call(child, 'GET', '/orders');
      expect(list.text).not.toContain(A.orderId);
    });

    it('owner-only routes act on the caller only: the child cannot withdraw the parent or a sibling, nor revoke the parent\'s invites', async () => {
      const inv = await t.call(A.owner, 'POST', '/sub-accounts/invites');
      expect(inv.status).toBe(201);
      for (const id of [A.owner.id, sibling.id, uuid()]) {
        const res = await t.call(child, 'DELETE', `/sub-accounts/${id}`);
        expect({ id: id === sibling.id ? 'sibling' : 'other', status: res.status }).toEqual({ id: id === sibling.id ? 'sibling' : 'other', status: 404 });
      }
      expect((await t.call(child, 'DELETE', `/sub-accounts/invites/${inv.body.data.id}`)).status).toBe(404);
      expect((await t.call(child, 'GET', '/sub-accounts/invites')).text).not.toContain(inv.body.data.id);
      expect((await row(sibling.id)).status).toBe('ACTIVE');
      // the parent's own invite is untouched
      expect((await t.ds.query(`SELECT status FROM sub_account_invites WHERE id = $1`, [inv.body.data.id]))[0].status).toBe('PENDING');
    });
  });

  describe('invite link', () => {
    it('is one-time: the first registration uses it, the second gets 400 SUB_ACCOUNT_INVITE_INVALID; the new account is ACTIVE under the owner', async () => {
      const owner = await t.mkUser({ roles: ['BUYER'] });
      const inv = await t.call(owner, 'POST', '/sub-accounts/invites');
      expect(inv.status).toBe(201);
      const token: string = inv.body.data.token;
      expect(typeof token).toBe('string');
      const mail = email('inv');
      const start = await t.call(null, 'POST', '/auth/register', { body: { email: mail, inviteToken: token } });
      expect(start.status).toBeLessThan(300);
      await planCode('registerOtp', mail);
      const done = await t.call(null, 'POST', '/auth/register/verify-otp', { body: { email: mail, otp: CODE, password: PW } });
      expect(done.status).toBeLessThan(300);
      expect(await row(await idOf(mail))).toMatchObject({ status: 'ACTIVE', parent_account_id: owner.id, root_account_id: owner.id });
      const again = await t.call(null, 'POST', '/auth/register', { body: { email: email('inv2'), inviteToken: token } });
      expect({ status: again.status, code: again.body.data.code }).toEqual({ status: 400, code: 'SUB_ACCOUNT_INVITE_INVALID' });
      // SQL: the used invite is marked and bound to the account that used it
      const inviteRow = (await t.ds.query(`SELECT status, used_by_user_id FROM sub_account_invites WHERE id = $1`, [inv.body.data.id]))[0];
      expect(inviteRow).toEqual({ status: 'USED', used_by_user_id: await idOf(mail) });
    });

    it('a revoked or expired link, and a link of another owner revoked by a stranger, behave: invalid / 404, and lists never show the token', async () => {
      const owner = await t.mkUser({ roles: ['BUYER'] });
      const other = await t.mkUser({ roles: ['BUYER'] });
      const revoked = await t.call(owner, 'POST', '/sub-accounts/invites');
      const expired = await t.call(owner, 'POST', '/sub-accounts/invites');
      expect((await t.call(other, 'DELETE', `/sub-accounts/invites/${revoked.body.data.id}`)).status).toBe(404); // stranger
      expect((await t.call(owner, 'DELETE', `/sub-accounts/invites/${revoked.body.data.id}`)).status).toBe(200);
      // SQL: the link is past its expiry (the clock of the check is the database clock)
      await t.ds.query(`UPDATE sub_account_invites SET expires_at = now() - interval '1 second' WHERE id = $1`, [expired.body.data.id]);
      for (const token of [revoked.body.data.token, expired.body.data.token]) {
        const res = await t.call(null, 'POST', '/auth/register', { body: { email: email('dead'), inviteToken: token } });
        expect({ status: res.status, code: res.body.data.code }).toEqual({ status: 400, code: 'SUB_ACCOUNT_INVITE_INVALID' });
      }
      const list = await t.call(owner, 'GET', '/sub-accounts/invites');
      expect(list.status).toBe(200);
      expect(list.text).not.toContain(revoked.body.data.token);
      expect(list.text).not.toContain(expired.body.data.token);
      expect((await t.call(other, 'GET', '/sub-accounts/invites')).text).not.toContain(revoked.body.data.id);
    });
  });

  describe('pending reservations: decline and the 7-day expiry', () => {
    it('declined: the slot comes back, the e-mail is free, the owner cannot re-reserve it at once; a wrong code changes nothing', async () => {
      const owner = await t.mkUser({ roles: ['BUYER'] });
      const mail = email('dec');
      const made = await create(owner, mail);
      expect(made.status).toBe(201);
      expect((await row(owner.id)).sub_account_count).toBe(1);
      expect((await t.call(null, 'POST', '/auth/forgot-password/request-otp', { body: { email: mail } })).status).toBe(200);
      await planCode('passwordResetOtp', mail);
      const wrong = await t.call(null, 'POST', '/auth/sub-account/decline', { body: { email: mail, code: '000000' } });
      expect(wrong.status).toBeGreaterThanOrEqual(400);
      expect((await row(made.body.data.id)).status).toBe('PENDING_ACTIVATION');
      const ok = await t.call(null, 'POST', '/auth/sub-account/decline', { body: { email: mail, code: CODE } });
      expect(ok.status).toBe(200);
      expect((await row(owner.id)).sub_account_count).toBe(0);
      expect((await row(made.body.data.id)).status).toBe('DELETED');
      expect((await create(owner, mail)).status).toBeGreaterThanOrEqual(400); // cooldown after a decline
    });

    it('expiry: a reservation older than 7 days is released by the sweep (slot back, e-mail free, claim refused), one 1 minute younger stays', async () => {
      const owner = await t.mkUser({ roles: ['BUYER'] });
      const [oldMail, youngMail] = [email('old'), email('young')];
      const oldId = (await create(owner, oldMail)).body.data.id;
      const youngId = (await create(owner, youngMail)).body.data.id;
      // SQL: move the reservation dates: 7 days + 1 minute ago (expired) and 7 days - 1 minute ago (still alive)
      await t.ds.query(`UPDATE users SET created_at = now() - interval '7 days' - interval '1 minute' WHERE id = $1`, [oldId]);
      await t.ds.query(`UPDATE users SET created_at = now() - interval '7 days' + interval '1 minute' WHERE id = $1`, [youngId]);
      expect((await row(owner.id)).sub_account_count).toBe(2);
      // the sweep takes a database-wide advisory lock (another spec file may hold it for a moment and the sweep then returns 0): repeat
      // until the expired row is gone, bounded, and assert on the ROWS, not on the return value
      const job = t.get(SubAccountClaimExpiryJob);
      for (let i = 0; i < 200 && (await row(oldId)).status !== 'DELETED'; i++) {
        await job.sweep();
        await new Promise((r) => setImmediate(r));
      }
      expect((await row(oldId)).status).toBe('DELETED');
      expect((await row(youngId)).status).toBe('PENDING_ACTIVATION');
      expect((await row(owner.id)).sub_account_count).toBe(1);
      // the e-mail of the expired one can be reserved again at once (an expiry sets no cooldown)
      expect((await create(owner, oldMail)).status).toBe(201);
      // the expired reservation cannot be claimed any more (its code died with it)
      await t.call(null, 'POST', '/auth/forgot-password/request-otp', { body: { email: oldMail } });
      expect((await row(oldId)).status).toBe('DELETED');
    });
  });

  describe('regions: the order carries its region for ever (AREA E-4)', () => {
    it('a child\'s order: stamped with the region the buyer chose, sits in the owner tree, never changes (route, region switch, raw SQL)', async () => {
      const A = await buildSide(t, 'A');
      const mail = email('buyer');
      expect((await create(A.buyer, mail, { regionCode: 'VN' })).status).toBe(201);
      const child = await claim(mail);
      expect((await row(child.id)).region_code).toBe('VN');
      const checkout = (extra: object = {}) =>
        t.call(child, 'POST', '/orders/checkout', {
          body: {
            items: [{ variantId: A.variantId, quantity: 1 }],
            shippingAddress: { fullName: 'Kid', phone: '0900', line1: 'Road 1', city: 'Hanoi' },
            paymentMethod: 'OFF_PLATFORM',
            ...extra,
          },
        });
      const first = await checkout();
      expect(first.status).toBe(201);
      const orderId: string = first.body.data.id;
      const stored = async () => (await t.ds.query('SELECT buyer_id, region_code FROM orders WHERE id = $1', [orderId]))[0];
      expect(await stored()).toEqual({ buyer_id: child.id, region_code: 'VN' });
      // the order sits in the owner's tree: the buyer's closure ancestors are the owner chain
      const anc = await t.ds.query(`SELECT ancestor_id FROM mlm_closure WHERE descendant_id = $1 AND depth = 1`, [child.id]);
      expect(anc.map((r: { ancestor_id: string }) => r.ancestor_id)).toEqual([A.buyer.id]);
      // 1. no route changes the region of an order (whitelist: the field does not exist on any order route)
      expect((await t.call(A.owner, 'PATCH', `/orders/${orderId}/status`, { body: { status: 'CONFIRMED', regionCode: 'TW' } })).status).toBe(400);
      // 2. the buyer switches region: existing orders keep theirs, the next one takes the new region
      expect((await t.call(child, 'PATCH', '/users/me/region', { body: { regionCode: 'TW' } })).status).toBe(200);
      expect(await stored()).toEqual({ buyer_id: child.id, region_code: 'VN' });
      const second = await checkout();
      expect(second.status).toBe(201);
      expect((await t.ds.query('SELECT region_code FROM orders WHERE id = $1', [second.body.data.id]))[0].region_code).toBe('TW');
      // 3. the database itself refuses an UPDATE of the region (trigger orders_region_immutable)
      await expect(t.ds.query(`UPDATE orders SET region_code = 'TW' WHERE id = $1`, [orderId])).rejects.toThrow();
      expect(await stored()).toEqual({ buyer_id: child.id, region_code: 'VN' });
      // 4. a region that does not exist, or is switched off, is refused before anything is reserved
      const stock = async () => (await t.ds.query('SELECT available_stock FROM warehouse_inventories WHERE variant_id = $1', [A.variantId]))[0].available_stock;
      const before = await stock();
      const ghost = await checkout({ regionCode: 'ZZ' });
      expect({ status: ghost.status, code: ghost.body.data.code }).toEqual({ status: 400, code: 'REGION_INVALID' });
      // SQL: switch the region MY off for the duration of the check
      await t.ds.query(`UPDATE regions SET enabled = false WHERE code = 'MY'`);
      try {
        const off = await checkout({ regionCode: 'my' });
        expect({ status: off.status, code: off.body.data.code }).toEqual({ status: 400, code: 'REGION_INVALID' });
      } finally {
        await t.ds.query(`UPDATE regions SET enabled = true WHERE code = 'MY'`);
      }
      expect(await stock()).toBe(before);
    });
  });
});

const uuid = () => randomUUID();
