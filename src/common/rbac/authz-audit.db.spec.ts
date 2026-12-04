jest.mock('archiver', () => ({ ZipArchive: class {} }));

import 'reflect-metadata';
import { Actor, AuthzApp, bootAuthzApp } from '../testing/authz-app-kit';
import { buildSide, buildWorld, World } from '../testing/authz-world';

/**
 * AREA E (5): the audit trail of money and permission operations, read from the `audit_logs` table after driving the real
 * routes. "Enough" means (oracle written from the purpose of an audit log, not from the code): WHO (actor id + e-mail of the
 * caller), WHAT (a stable action name), ON WHAT (resource type + id, or the target in meta), THE CHANGE (the new value, and the
 * previous value whenever something that already had a value is overwritten), WHY (reason, when the route takes one).
 * Also: a REFUSED attempt (403) or a failed one (400) never leaves a `success` row, and the data did not move.
 * Gaps are pinned with `it.failing` and a one-line repro; each says which field is missing.
 */
describe('audit trail of money and permission changes (AREA E-5)', () => {
  let t: AuthzApp;
  let w: World;

  beforeAll(async () => {
    t = await bootAuthzApp('audit');
    w = await buildWorld(t);
  }, 120_000);
  afterAll(async () => t.close());
  afterEach(() => expect(t.throttled()).toBe(0));

  interface AuditRow {
    action: string; outcome: string; actor_id: string | null; actor_email: string | null; resource_type: string | null;
    resource_id: string | null; before_json: Record<string, any> | null; after_json: Record<string, any> | null; reason: string | null; meta: Record<string, any> | null;
  }
  const count = async (action: string): Promise<number> => (await t.ds.query('SELECT count(*)::int n FROM audit_logs WHERE action = $1', [action]))[0].n;

  /** the audit row is written after the response (fire and forget): poll the table until the row of THIS call is there (no fixed sleep) */
  const rowAfter = async (action: string, before: number, resourceId?: string): Promise<AuditRow> => {
    for (let i = 0; i < 2000; i++) {
      const rows: AuditRow[] = await t.ds.query(
        `SELECT * FROM audit_logs WHERE action = $1 AND ($2::text IS NULL OR resource_id = $2) ORDER BY ts DESC`,
        [action, resourceId ?? null],
      );
      if (rows.length > before || (resourceId && rows.length > 0)) return rows[0];
      await new Promise((r) => setImmediate(r));
    }
    throw new Error(`no audit row for ${action}`);
  };
  const who = (r: AuditRow, a: Actor) => expect({ actor: r.actor_id, email: r.actor_email, outcome: r.outcome }).toEqual({ actor: a.id, email: a.email, outcome: 'success' });
  const flat = (r: AuditRow) => JSON.stringify([r.meta, r.before_json, r.after_json, r.reason]);

  describe('wallet adjustment (SUPER_ADMIN)', () => {
    it('credit and debit: actor, wallet transaction, target user, signed amount and note are recorded, and match the ledger row', async () => {
      const A = await buildSide(t, 'A');
      for (const [amount, note] of [['10', 'goodwill'], ['-3', 'correction']] as const) {
        const n = await count('admin.wallet.adjust');
        const res = await t.call(w.superAdmin, 'POST', '/admin/wallet/adjust', { body: { userId: A.buyer.id, amount, note } });
        expect(res.status).toBe(200);
        const row = await rowAfter('admin.wallet.adjust', n, res.body.data.txId);
        who(row, w.superAdmin);
        expect(row).toMatchObject({ resource_type: 'wallet_transaction', resource_id: res.body.data.txId });
        expect(row.meta).toMatchObject({ userId: A.buyer.id, amount: `${amount}.00`, note });
        // SQL: the ledger row the audit row points at agrees with it
        const tx = (await t.ds.query('SELECT user_id, direction, amount, reason FROM wallet_transactions WHERE id = $1', [res.body.data.txId]))[0];
        expect({ u: tx.user_id, d: tx.direction, a: tx.amount, r: tx.reason }).toEqual({ u: A.buyer.id, d: amount.startsWith('-') ? 'OUT' : 'IN', a: `${amount.replace('-', '')}.00`, r: 'ADJUST' });
      }
    });

    it('refused (ADMIN, CS, BUYER, SELLER: 403) and failed (debit beyond the balance: 400) attempts leave no success row and no money moves', async () => {
      const A = await buildSide(t, 'A');
      const wallet = async () => JSON.stringify(await t.ds.query('SELECT available_balance, frozen_balance FROM wallets WHERE user_id = $1', [A.buyer.id]));
      const before = await wallet();
      const n = await count('admin.wallet.adjust');
      for (const caller of [w.admin, w.platform.cs, w.platform.acc, A.buyer, A.owner]) {
        expect((await t.call(caller, 'POST', '/admin/wallet/adjust', { body: { userId: A.buyer.id, amount: '5.00', note: 'x' } })).status).toBe(403);
      }
      const over = await t.call(w.superAdmin, 'POST', '/admin/wallet/adjust', { body: { userId: A.buyer.id, amount: '-99999', note: 'x' } });
      expect(over.status).toBe(400);
      expect(await wallet()).toEqual(before);
      expect(await count('admin.wallet.adjust')).toBe(n);
    });
  });

  describe('withdrawal decisions (ADMIN)', () => {
    it('approve and reject: the deciding admin, the payout request and the owner of the money are recorded', async () => {
      const A = await buildSide(t, 'A');
      // SQL: the request froze its amount when it was made (the fixture inserts the request row directly)
      await t.ds.query(`UPDATE wallets SET available_balance = 400, frozen_balance = 100 WHERE user_id = $1`, [A.buyer.id]);
      const approve = await t.call(w.admin, 'POST', `/admin/wallet/payouts/${A.payoutRequestId}/approve`, { body: {} });
      expect(approve.status).toBe(200);
      const a = await rowAfter('admin.wallet.payout.approve', 0, A.payoutRequestId);
      who(a, w.admin);
      expect(a).toMatchObject({ resource_type: 'payout_request', resource_id: A.payoutRequestId });
      expect(a.meta).toMatchObject({ userId: A.buyer.id, amount: '100.00' });

      const B = await buildSide(t, 'B');
      await t.ds.query(`UPDATE wallets SET available_balance = 400, frozen_balance = 100 WHERE user_id = $1`, [B.buyer.id]);
      const reject = await t.call(w.admin, 'POST', `/admin/wallet/payouts/${B.payoutRequestId}/reject`, { body: { reason: 'bank name does not match the holder' } });
      expect(reject.status).toBe(200);
      const r = await rowAfter('admin.wallet.payout.reject', 0, B.payoutRequestId);
      who(r, w.admin);
      expect(r).toMatchObject({ resource_type: 'payout_request', resource_id: B.payoutRequestId });
      expect(flat(r)).toContain('bank name does not match the holder'); // WHY is kept
      expect(flat(r)).toContain(B.buyer.id);
    });

    it('a buyer or seller cannot decide a withdrawal (403), the request stays PENDING and nothing is logged as a success', async () => {
      const A = await buildSide(t, 'A');
      const n = await count('admin.wallet.payout.approve');
      for (const caller of [A.buyer, A.owner, A.staff.wh]) {
        expect((await t.call(caller, 'POST', `/admin/wallet/payouts/${A.payoutRequestId}/approve`, { body: {} })).status).toBe(403);
      }
      expect((await t.ds.query('SELECT status FROM payout_requests WHERE id = $1', [A.payoutRequestId]))[0].status).toBe('PENDING');
      expect(await count('admin.wallet.payout.approve')).toBe(n);
    });
  });

  describe('MLM rank change (SUPER_ADMIN)', () => {
    it('records the actor, the account and the NEW rank', async () => {
      const A = await buildSide(t, 'A');
      const n = await count('admin.mlm.rank.set');
      expect((await t.call(w.superAdmin, 'PATCH', `/admin/mlm/users/${A.buyer.id}/rank`, { body: { rank: 2 } })).status).toBe(200);
      const row = await rowAfter('admin.mlm.rank.set', n, A.buyer.id);
      who(row, w.superAdmin);
      expect(row).toMatchObject({ resource_type: 'user', resource_id: A.buyer.id });
      expect(row.meta).toMatchObject({ mlmRank: 2 });
    });

    // E-5a repro: PATCH /admin/mlm/users/<u>/rank {rank:2} then {rank:3}: the second row says mlmRank 3 and does not say it was 2.
    it.failing('records the PREVIOUS rank as well (a rank change overwrites a value: from -> to must be reconstructible)', async () => {
      const A = await buildSide(t, 'A');
      await t.call(w.superAdmin, 'PATCH', `/admin/mlm/users/${A.buyer.id}/rank`, { body: { rank: 2 } });
      const n = await count('admin.mlm.rank.set');
      await t.call(w.superAdmin, 'PATCH', `/admin/mlm/users/${A.buyer.id}/rank`, { body: { rank: 3 } });
      const row = await rowAfter('admin.mlm.rank.set', n, A.buyer.id);
      expect(JSON.stringify([row.before_json, row.meta])).toMatch(/"(from|previous|before|oldRank|fromRank|previousRank)[A-Za-z]*":\s*2|"mlmRank":\s*2/);
      expect(row.meta?.mlmRank).toBe(3); // the new value stays present
    });

    it('ADMIN, CS and the account itself cannot change a rank (403), the rank is unchanged and no row is written', async () => {
      const A = await buildSide(t, 'A');
      const n = await count('admin.mlm.rank.set');
      for (const caller of [w.admin, w.platform.cs, A.buyer, A.owner]) {
        expect((await t.call(caller, 'PATCH', `/admin/mlm/users/${A.buyer.id}/rank`, { body: { rank: 5 } })).status).toBe(403);
      }
      expect((await t.ds.query('SELECT mlm_rank FROM users WHERE id = $1', [A.buyer.id]))[0].mlm_rank).toBe(0);
      expect(await count('admin.mlm.rank.set')).toBe(n);
    });
  });

  describe('RBAC matrix (SUPER_ADMIN)', () => {
    afterEach(async () => {
      await t.call(w.superAdmin, 'POST', '/admin/rbac/matrix/reset', { body: {} }); // leave the matrix at its defaults
    });

    it('an override is written with the actor, and the runtime matrix really changed (CS loses a permission)', async () => {
      const n = await count('admin.rbac.matrix.update');
      const res = await t.call(w.superAdmin, 'PUT', '/admin/rbac/matrix/overrides', { body: { cells: [{ role: 'CS', permission: 'VIEW_CUST_DATA', scope: 'NONE' }] } });
      expect(res.status).toBe(200);
      const row = await rowAfter('admin.rbac.matrix.update', n);
      who(row, w.superAdmin);
      expect(row.resource_type).toBe('rbac_matrix');
      expect((await t.call(w.platform.cs, 'GET', '/cs/customers')).status).toBe(403); // the change is live
    });

    // E-5b repro: PUT /admin/rbac/matrix/overrides {cells:[{role:'CS',permission:'VIEW_CUST_DATA',scope:'NONE'}]} -> audit meta = {upserted:1, cleared:0}; fixed: the new scope of every changed cell is recorded (logic sheet #43).
    it('names WHICH role / permission / scope was changed (a permission change that cannot be read back from the log)', async () => {
      const n = await count('admin.rbac.matrix.update');
      await t.call(w.superAdmin, 'PUT', '/admin/rbac/matrix/overrides', { body: { cells: [{ role: 'CS', permission: 'VIEW_CUST_DATA', scope: 'NONE' }] } });
      const row = await rowAfter('admin.rbac.matrix.update', n);
      const text = flat(row);
      for (const must of ['CS', 'VIEW_CUST_DATA', 'NONE']) expect(text).toContain(must);
    });

    // E-5c repro: reset after an override -> audit meta = null: the overrides that were wiped are not recorded.
    it.failing('a reset records what it removed (the overrides in force before the reset)', async () => {
      await t.call(w.superAdmin, 'PUT', '/admin/rbac/matrix/overrides', { body: { cells: [{ role: 'CS', permission: 'VIEW_CUST_DATA', scope: 'NONE' }] } });
      const n = await count('admin.rbac.matrix.reset');
      await t.call(w.superAdmin, 'POST', '/admin/rbac/matrix/reset', { body: {} });
      const row = await rowAfter('admin.rbac.matrix.reset', n);
      expect(flat(row)).toContain('VIEW_CUST_DATA');
    });

    it('nobody but SUPER_ADMIN can change the matrix (403), nothing changes and nothing is logged', async () => {
      const n = await count('admin.rbac.matrix.update');
      for (const caller of [w.admin, w.platform.acc, w.platform.cs, w.A.owner, w.A.buyer]) {
        expect((await t.call(caller, 'PUT', '/admin/rbac/matrix/overrides', { body: { cells: [{ role: 'BUYER', permission: 'VIEW_ORDER', scope: 'ALL' }] } })).status).toBe(403);
      }
      expect((await t.ds.query('SELECT count(*)::int n FROM rbac_permission_overrides'))[0].n).toBe(0);
      expect(await count('admin.rbac.matrix.update')).toBe(n);
    });
  });

  describe('quarterly GLOBAL run and the acceptCurrentRanks flag (SUPER_ADMIN)', () => {
    it.each([[true, '2025Q4'], [false, '2025Q3']])('acceptCurrentRanks=%s is recorded with the actor and the period', async (flag, periodKey) => {
      const n = await count('admin.mlm.commissions.run_quarterly');
      const res = await t.call(w.superAdmin, 'POST', '/admin/mlm/commissions/run-quarterly', { body: { periodKey, acceptCurrentRanks: flag } });
      expect(res.status).toBe(200);
      const row = await rowAfter('admin.mlm.commissions.run_quarterly', n, periodKey);
      who(row, w.superAdmin);
      expect(row).toMatchObject({ resource_type: 'period', resource_id: periodKey });
      expect(row.meta?.acceptCurrentRanks).toBe(flag);
    });

    it('ADMIN, ACCOUNTANT and sellers cannot run it or set the flag (403); no row, no batch is created', async () => {
      const n = await count('admin.mlm.commissions.run_quarterly');
      const batches = async () => (await t.ds.query('SELECT count(*)::int n FROM settlement_batches'))[0].n;
      const b = await batches();
      for (const caller of [w.admin, w.platform.acc, w.A.owner, w.A.buyer]) {
        expect((await t.call(caller, 'POST', '/admin/mlm/commissions/run-quarterly', { body: { periodKey: '2025Q2', acceptCurrentRanks: true } })).status).toBe(403);
      }
      expect(await count('admin.mlm.commissions.run_quarterly')).toBe(n);
      expect(await batches()).toBe(b);
    });
  });

  describe('staff roles (SUPER_ADMIN) and settings', () => {
    it('assigning roles records the actor, the account and the new roles', async () => {
      const A = await buildSide(t, 'A');
      const n = await count('admin.staff.assign_roles');
      const res = await t.call(w.superAdmin, 'PATCH', `/admin/staff/${A.staff.cs.id}/roles`, { body: { roles: ['WAREHOUSE'] } });
      expect(res.status).toBe(200);
      const row = await rowAfter('admin.staff.assign_roles', n, A.staff.cs.id);
      who(row, w.superAdmin);
      expect(row).toMatchObject({ resource_type: 'user', resource_id: A.staff.cs.id });
      expect(row.meta?.roles).toEqual(['WAREHOUSE']);
    });

    // E-5d repro: PATCH /admin/staff/<cs>/roles {roles:['WAREHOUSE']} -> audit meta = {roles:['WAREHOUSE'], shopId}: the previous role CS is lost.
    it.failing('records the PREVIOUS roles (a role change overwrites a permission set)', async () => {
      const A = await buildSide(t, 'A');
      const n = await count('admin.staff.assign_roles');
      await t.call(w.superAdmin, 'PATCH', `/admin/staff/${A.staff.cs.id}/roles`, { body: { roles: ['WAREHOUSE'] } });
      const row = await rowAfter('admin.staff.assign_roles', n, A.staff.cs.id);
      expect(flat(row)).toContain('CS');
    });

    it('a setting change records key, old value, new value, reason and the actor (and refused callers write nothing)', async () => {
      const n = await count('admin.settings.update');
      const res = await t.call(w.superAdmin, 'PUT', '/admin/settings/maxSubAccountDepth', { body: { value: 12, reason: 'authz audit probe' } });
      expect(res.status).toBe(200);
      const row = await rowAfter('admin.settings.update', n, 'maxSubAccountDepth');
      who(row, w.superAdmin);
      expect(row).toMatchObject({ resource_type: 'system_setting', reason: 'authz audit probe' });
      expect(row.before_json).toEqual({ value: 20 });
      expect(row.after_json).toEqual({ value: 12 });
      const n2 = await count('admin.settings.update');
      for (const caller of [w.admin, w.platform.acc, w.A.owner]) {
        expect((await t.call(caller, 'PUT', '/admin/settings/maxSubAccountDepth', { body: { value: 3, reason: 'attempt by a non super admin' } })).status).toBe(403);
      }
      expect(await count('admin.settings.update')).toBe(n2);
      await t.call(w.superAdmin, 'PUT', '/admin/settings/maxSubAccountDepth', { body: { value: 20, reason: 'restore default' } });
    });
  });

  it('every audit row of these operations carries a timestamp and an actor (no anonymous money / permission change)', async () => {
    // self-sufficient (random test order): make one audited money change here and wait for its row, so the table is never empty
    const A = await buildSide(t, 'A');
    const n = await count('admin.wallet.adjust');
    const res = await t.call(w.superAdmin, 'POST', '/admin/wallet/adjust', { body: { userId: A.buyer.id, amount: '1.00', note: 'audit completeness probe' } });
    expect(res.status).toBe(200);
    await rowAfter('admin.wallet.adjust', n, res.body.data.txId);
    const rows: Array<{ action: string; actor_id: string | null; ts: Date | null }> = await t.ds.query(
      `SELECT action, actor_id, ts FROM audit_logs WHERE action LIKE 'admin.%'`,
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((r) => !r.actor_id || !r.ts).map((r) => r.action)).toEqual([]);
  });
});
