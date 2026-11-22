import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { ErrorCode } from '../../common/errors/error-codes';
import { openSubAccountsDb, SubAccountsKit } from '../../common/testing/sub-accounts-kit';
import { MlmOpsService } from '../mlm/mlm-ops.service';
import { User } from '../users/entities/user.entity';
import { fakeRedis } from '../../common/testing/fake-redis';
import { SubAccountBudgetService } from './sub-account-budget.service';
import { SubAccountsService } from './sub-accounts.service';
import { hashInviteToken } from './sub-accounts-core.service';
import { checkSubAccountConsistency, consistencyViolations } from './sub-accounts-consistency';

/**
 * C4 on real Postgres: INV-S1 (cap under 160 concurrent creations), INV-S2 (no cycles), INV-S3 (root = independent
 * recursive oracle), INV-S4 (referrer = owner, closure = chain), INV-S6 (audit, one-time token), delete paths, races.
 * The pool is small (4) on purpose: a creation that needed a second connection while holding one would starve it.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('sub-accounts core (C4, real DB)', () => {
  jest.setTimeout(180000);
  let kit: SubAccountsKit;
  const actorOf = (id: string) => ({ id, email: `${id}@a.test` });
  const email = () => `s${randomUUID().slice(0, 12)}@example.com`;

  const create = (parent: string, opts: { email?: string; regionCode?: string } = {}) =>
    kit.core.createUnder(
      parent,
      { email: opts.email ?? email(), passwordHash: 'h', regionCode: opts.regionCode },
      'ADMIN', // ACTIVE at once (an OWNER-created account waits for its e-mail holder: see sub-accounts.pending.db.spec)
      actorOf(parent),
    );
  const setSetting = (key: 'maxSubAccountsPerAccount' | 'maxSubAccountDepth', v: number) =>
    kit.settings.set({ id: randomUUID() } as never, key, v, 'test');
  const resetSettings = async () => {
    await kit.ds.query('TRUNCATE system_settings');
    // the settings cache lives 15 s: a fresh service per test would be cleaner, so reload by writing the defaults
    await setSetting('maxSubAccountsPerAccount', 100);
    await setSetting('maxSubAccountDepth', 20);
  };
  const count = async (sql: string, p: unknown[] = []) =>
    Number((await kit.ds.query(sql, p))[0].n);
  const counterOf = async (id: string) =>
    Number((await kit.ds.query('SELECT sub_account_count AS n FROM users WHERE id = $1', [id]))[0].n);
  const expectConsistent = async () => {
    expect(consistencyViolations(await checkSubAccountConsistency(kit.ds))).toEqual([]);
  };
  const auditRows = async (action: string, resourceId: string, expected = 1) => {
    let rows: Array<{ actor_id: string; reason: string | null; meta: Record<string, unknown> }> = [];
    for (let i = 0; i < 100; i += 1) {
      rows = await kit.ds.query(
        `SELECT actor_id, reason, meta FROM audit_logs WHERE action = $1 AND resource_id = $2`,
        [action, resourceId],
      );
      if (rows.length >= expected) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    return rows;
  };

  beforeAll(async () => {
    kit = await openSubAccountsDb('t_subacc');
  });
  afterAll(async () => {
    await kit.close();
  });
  beforeEach(async () => {
    await kit.ds.query(
      'TRUNCATE sub_account_invites, wallets, mlm_closure, audit_logs RESTART IDENTITY CASCADE',
    );
    await kit.ds.query('ALTER TABLE users DISABLE TRIGGER trg_users_account_tree_immutable');
    await kit.ds.query('TRUNCATE users CASCADE');
    await kit.ds.query('ALTER TABLE users ENABLE TRIGGER trg_users_account_tree_immutable');
    await resetSettings();
  });

  // ------------------------------------------------------------------ INV-S1
  it('INV-S1: 160 concurrent creations under one parent: exactly 100 succeed, 60 get 409 SUB_ACCOUNT_LIMIT, counter = real count', async () => {
    const parent = await kit.mkUser();
    const results = await Promise.allSettled(Array.from({ length: 160 }, () => create(parent)));
    const ok = results.filter((r) => r.status === 'fulfilled');
    const bad = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(ok).toHaveLength(100);
    expect(bad).toHaveLength(60);
    for (const r of bad) {
      expect(r.reason).toMatchObject({ code: ErrorCode.SUB_ACCOUNT_LIMIT });
      expect((r.reason as { getStatus(): number }).getStatus()).toBe(409);
    }
    expect(await counterOf(parent)).toBe(100);
    expect(await count('SELECT COUNT(*) AS n FROM users WHERE parent_account_id = $1', [parent])).toBe(100);
    expect(await count('SELECT COUNT(*) AS n FROM wallets')).toBe(100); // no wallet for a refused creation
    expect(
      await count('SELECT COUNT(*) AS n FROM mlm_closure WHERE ancestor_id = $1 AND depth = 1', [parent]),
    ).toBe(100);
    await expectConsistent();
    expect((await auditRows('admin.user.sub_account.create', ok[0].status === 'fulfilled' ? ok[0].value.user.id : ''))).toHaveLength(1);
  });

  it('the cap is per account: a sub-account has its own full allowance, the owner counter does not move for it', async () => {
    await setSetting('maxSubAccountsPerAccount', 3);
    const root = await kit.mkUser();
    const kids: string[] = [];
    for (let i = 0; i < 3; i += 1) kids.push((await create(root)).user.id);
    await expect(create(root)).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_LIMIT });
    for (let i = 0; i < 3; i += 1) await create(kids[0]); // nested: its own 3
    await expect(create(kids[0])).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_LIMIT });
    await create(kids[1]); // another sub-account is not affected by kids[0] being full
    expect(await counterOf(root)).toBe(3);
    expect(await counterOf(kids[0])).toBe(3);
    expect(await counterOf(kids[1])).toBe(1);
    await expectConsistent();
  });

  it('lowering the cap binds new creations only; raising it lets creation continue', async () => {
    const root = await kit.mkUser();
    for (let i = 0; i < 3; i += 1) await create(root);
    await setSetting('maxSubAccountsPerAccount', 2);
    await expect(create(root)).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_LIMIT });
    expect(await counterOf(root)).toBe(3);
    await setSetting('maxSubAccountsPerAccount', 4);
    await create(root);
    expect(await counterOf(root)).toBe(4);
  });

  it('nesting depth is capped by maxSubAccountDepth and a refused creation leaves no trace', async () => {
    await setSetting('maxSubAccountDepth', 3);
    const root = await kit.mkUser();
    const a = (await create(root)).user.id; // depth 1
    const b = (await create(a)).user.id; // depth 2
    const c = (await create(b)).user; // depth 3
    expect(c.rootAccountId).toBe(root);
    await expect(create(c.id)).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_DEPTH_LIMIT });
    expect(await counterOf(c.id)).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM users')).toBe(4);
    await expectConsistent();
  });

  // ------------------------------------------------------------------ INV-S3 / S4 / S2
  it('INV-S3 / INV-S4: on a seeded random tree root = the recursive oracle, referrer = owner, closure = chain', async () => {
    await setSetting('maxSubAccountsPerAccount', 4);
    await setSetting('maxSubAccountDepth', 8);
    let seed = 20260721;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
    const roots = [await kit.mkUser(), await kit.mkUser(), await kit.mkUser()];
    const all = [...roots];
    // an ordinary referee (NOT a sub-account) under a root, with a sub-account below it: both kinds mix in one tree
    const referee = await kit.mkUser({ referrerId: roots[0] });
    all.push(referee);
    let made = 0;
    for (let i = 0; i < 400 && made < 90; i += 1) {
      const parent = all[Math.floor(rnd() * all.length)];
      try {
        all.push((await create(parent)).user.id);
        made += 1;
      } catch (err) {
        expect(['SUB_ACCOUNT_LIMIT', 'SUB_ACCOUNT_DEPTH_LIMIT']).toContain((err as { code: string }).code);
      }
    }
    expect(made).toBeGreaterThanOrEqual(80);
    await expectConsistent();
    // the oracle used here is written again, not imported: walk parent_account_id in JS
    const rows: Array<{ id: string; parent_account_id: string | null; root_account_id: string; referrer_id: string | null }> =
      await kit.ds.query('SELECT id, parent_account_id, root_account_id, referrer_id FROM users');
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const r of rows) {
      let top = r;
      while (top.parent_account_id) top = byId.get(top.parent_account_id)!;
      expect({ id: r.id, root: r.root_account_id }).toEqual({ id: r.id, root: top.id });
      if (r.parent_account_id) expect(r.referrer_id).toBe(r.parent_account_id);
    }
  });

  it('INV-S2: the owner never changes (trigger), entity saves cannot write parent/root/counter, no self parent', async () => {
    const root = await kit.mkUser();
    const other = await kit.mkUser();
    const child = (await create(root)).user;
    await expect(kit.ds.query('UPDATE users SET parent_account_id = $2 WHERE id = $1', [child.id, other])).rejects.toThrow(/immutable/);
    await expect(kit.ds.query('UPDATE users SET parent_account_id = NULL WHERE id = $1', [child.id])).rejects.toThrow(/immutable/);
    await expect(kit.ds.query('UPDATE users SET root_account_id = $2 WHERE id = $1', [child.id, other])).rejects.toThrow(/immutable/);
    await expect(kit.ds.query('UPDATE users SET parent_account_id = $1 WHERE id = $1', [root])).rejects.toThrow(/immutable|chk_users_not_own_parent/);
    await expect(kit.ds.query('UPDATE users SET parent_account_id = $1 WHERE id = $2', [child.id, root])).rejects.toThrow(/immutable/); // a cycle root -> child -> root
    await expect(kit.ds.query('UPDATE users SET sub_account_count = -1 WHERE id = $1', [root])).rejects.toThrow(/chk_users_sub_account_count/);
    // ordinary writes of other columns still pass (the trigger only fires on a change)
    await kit.ds.query(`UPDATE users SET full_name = 'x' WHERE id = $1`, [child.id]);
    // a stale whole-entity save with different values never writes the three columns
    const stale = await kit.ds.getRepository(User).findOneByOrFail({ id: root });
    await create(root);
    stale.fullName = 'Stale save';
    stale.subAccountCount = 0;
    stale.parentAccountId = other;
    stale.rootAccountId = other;
    await kit.ds.getRepository(User).save(stale);
    const [after] = await kit.ds.query('SELECT full_name, sub_account_count, parent_account_id, root_account_id FROM users WHERE id = $1', [root]);
    expect(after).toEqual({ full_name: 'Stale save', sub_account_count: 2, parent_account_id: null, root_account_id: root });
  });

  it('root is filled by the insert trigger for raw inserts, children inherit the owner root', async () => {
    const r = await kit.mkUser();
    expect((await kit.ds.query('SELECT root_account_id FROM users WHERE id = $1', [r]))[0].root_account_id).toBe(r);
    const kid = randomUUID();
    await kit.ds.query(
      `INSERT INTO users (id, email, password_hash, roles, parent_account_id, referrer_id) VALUES ($1, $2, 'x', 'BUYER', $3, $3)`,
      [kid, email(), r],
    );
    expect((await kit.ds.query('SELECT root_account_id FROM users WHERE id = $1', [kid]))[0].root_account_id).toBe(r);
  });

  it('INV-S2: reparenting a sub-account is refused (409); two concurrent reparents that would form a cycle: exactly one wins', async () => {
    const ops = new MlmOpsService(
      kit.users,
      kit.closure,
      { toUser: jest.fn() } as never,
      kit.audit,
      kit.ds,
    );
    const admin = { id: randomUUID(), email: 'adm@a.test', roles: ['SUPER_ADMIN'] } as never;
    const root = await kit.mkUser();
    const other = await kit.mkUser();
    const child = (await create(root)).user.id;
    await expect(ops.setReferrer(admin, child, other)).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_REPARENT_FORBIDDEN });
    await expect(ops.setReferrer(admin, child, null)).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_REPARENT_FORBIDDEN });
    expect((await kit.ds.query('SELECT referrer_id FROM users WHERE id = $1', [child]))[0].referrer_id).toBe(root);

    for (let i = 0; i < 12; i += 1) {
      const a = await kit.mkUser();
      const b = await kit.mkUser();
      const res = await Promise.allSettled([ops.setReferrer(admin, a, b), ops.setReferrer(admin, b, a)]);
      expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const lost = res.find((r): r is PromiseRejectedResult => r.status === 'rejected')!;
      expect(lost.reason).toMatchObject({ code: ErrorCode.REFERRER_INVALID });
      const [x, y] = [
        await count('SELECT COUNT(*) AS n FROM mlm_closure WHERE ancestor_id = $1 AND descendant_id = $2', [a, b]),
        await count('SELECT COUNT(*) AS n FROM mlm_closure WHERE ancestor_id = $1 AND descendant_id = $2', [b, a]),
      ];
      expect(x + y).toBe(1);
    }
    await expectConsistent();
  });

  it('reparenting an owner moves its sub-accounts with it and the owner chain stays intact; creating under it meanwhile keeps the closure exact', async () => {
    const ops = new MlmOpsService(kit.users, kit.closure, { toUser: jest.fn() } as never, kit.audit, kit.ds);
    const admin = { id: randomUUID(), email: 'adm@a.test', roles: ['SUPER_ADMIN'] } as never;
    for (let i = 0; i < 15; i += 1) {
      const owner = await kit.mkUser();
      const x = await kit.mkUser();
      const kid = (await create(owner)).user.id;
      await Promise.allSettled([ops.setReferrer(admin, owner, x), create(owner), create(kid)]);
    }
    await expectConsistent();
    expect(await count('SELECT COUNT(*) AS n FROM users WHERE parent_account_id IS NOT NULL AND root_account_id = parent_account_id')).toBeGreaterThan(0);
  });

  // ------------------------------------------------------------------ creation checks
  it('a duplicate email rolls the counter back; 20 concurrent creations with one email: exactly one account', async () => {
    const root = await kit.mkUser();
    const e = email();
    await create(root, { email: e });
    await expect(create(root, { email: e.toUpperCase() })).rejects.toMatchObject({ code: ErrorCode.EMAIL_ALREADY_IN_USE });
    expect(await counterOf(root)).toBe(1);
    const e2 = email();
    const res = await Promise.allSettled(Array.from({ length: 20 }, () => create(root, { email: e2 })));
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await counterOf(root)).toBe(2);
    expect(await count('SELECT COUNT(*) AS n FROM wallets')).toBe(2);
    await expectConsistent();
  });

  it('who can own sub-accounts: active customer accounts only; unknown / deleted owner is 404', async () => {
    const admin = await kit.mkUser({ roles: 'ADMIN' });
    const cs = await kit.mkUser({ roles: 'BUYER,CS' });
    const locked = await kit.mkUser({ status: 'LOCKED' });
    const pending = await kit.mkUser({ status: 'PENDING' });
    const deleted = await kit.mkUser({ status: 'DELETED' });
    const seller = await kit.mkUser({ roles: 'BUYER,SELLER' });
    const accountant = await kit.mkUser({ roles: 'ACCOUNTANT' });
    for (const id of [admin, cs, accountant, locked, pending]) {
      await expect(create(id)).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_PARENT_INVALID });
      expect(await counterOf(id)).toBe(0);
    }
    await expect(create(deleted)).rejects.toMatchObject({ code: ErrorCode.USER_NOT_FOUND });
    await expect(create(randomUUID())).rejects.toMatchObject({ code: ErrorCode.USER_NOT_FOUND });
    const s = await create(seller);
    expect(s.user.roles).toEqual(['BUYER']); // a sub-account starts as BUYER (D-C4-6: the normal upgrade path applies later)
  });

  it('region is not inherited: default TW whatever the owner chose; an explicit region is honoured; an invalid one writes nothing', async () => {
    const root = await kit.mkUser();
    await kit.ds.query(`UPDATE users SET region_code = 'VN' WHERE id = $1`, [root]);
    expect((await create(root)).user.regionCode).toBe('TW');
    expect((await create(root, { regionCode: 'vn' })).user.regionCode).toBe('VN');
    await expect(create(root, { regionCode: 'US' })).rejects.toMatchObject({ code: ErrorCode.REGION_INVALID });
    expect(await counterOf(root)).toBe(2);
  });

  it('the new account is a normal row: referrer = owner, BUYER, wallet, closure row at depth 1, audited with the path and the actor', async () => {
    const root = await kit.mkUser();
    const c = await kit.core.createUnder(root, { email: email(), passwordHash: 'h', fullName: ' Ann ' }, 'ADMIN', { id: root }, 'client asked');
    const [row] = await kit.ds.query('SELECT referrer_id, parent_account_id, root_account_id, status, roles, full_name, referral_code FROM users WHERE id = $1', [c.user.id]);
    expect(row).toEqual({ referrer_id: root, parent_account_id: root, root_account_id: root, status: 'ACTIVE', roles: 'BUYER', full_name: 'Ann', referral_code: null });
    expect(await count('SELECT COUNT(*) AS n FROM wallets WHERE user_id = $1', [c.user.id])).toBe(1);
    const [log] = await auditRows('admin.user.sub_account.create', c.user.id);
    expect(log.actor_id).toBe(root);
    expect(log.reason).toBe('client asked');
    expect(log.meta).toMatchObject({ parentAccountId: root, rootAccountId: root, path: 'ADMIN', depth: 1 });
    expect(JSON.stringify(log)).not.toContain('passwordHash');
  });

  // ------------------------------------------------------------------ delete paths
  it('deleting a sub-account gives the slot back in the same transaction; deleting twice (concurrently) releases once', async () => {
    await setSetting('maxSubAccountsPerAccount', 1);
    const root = await kit.mkUser();
    const kid = (await create(root)).user.id;
    await expect(create(root)).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_LIMIT });
    const res = await Promise.all([
      kit.usersRepo.softDelete(kid, `deleted_${kid}@anon.local`),
      kit.usersRepo.softDelete(kid, `deleted_${kid}@anon.local`),
    ]);
    expect(res.filter((r) => r !== null)).toHaveLength(1);
    expect(res.find((r) => r)).toEqual({ parentAccountId: root });
    expect(await counterOf(root)).toBe(0);
    await create(root); // the slot is free again
    expect(await counterOf(root)).toBe(1);
    await expectConsistent();
  });

  it('an owner with live sub-accounts cannot be deleted (409); once they are gone it can', async () => {
    const root = await kit.mkUser();
    const kid = (await create(root)).user.id;
    await expect(kit.users.softDelete(root)).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_HAS_CHILDREN });
    expect((await kit.ds.query('SELECT status FROM users WHERE id = $1', [root]))[0].status).toBe('ACTIVE');
    await kit.users.softDelete(kid);
    await kit.users.softDelete(root);
    expect((await kit.ds.query('SELECT status FROM users WHERE id = $1', [root]))[0].status).toBe('DELETED');
    await expect(create(root)).rejects.toMatchObject({ code: ErrorCode.USER_NOT_FOUND });
  });

  it('race: deleting an account while a sub-account is created under it never leaves a live child under a deleted parent', async () => {
    const outcomes = new Set<string>();
    for (let i = 0; i < 25; i += 1) {
      const root = await kit.mkUser();
      const mid = (await create(root)).user.id;
      const [d, c] = await Promise.allSettled([kit.users.softDelete(mid), create(mid)]);
      outcomes.add(`${d.status}/${c.status}`);
      // either the delete won (create then fails with 404) or the create won (delete then fails with 409): never both
      expect([d.status, c.status].filter((s) => s === 'fulfilled')).toHaveLength(1);
      const [m] = await kit.ds.query('SELECT status, sub_account_count FROM users WHERE id = $1', [mid]);
      const live = await count(`SELECT COUNT(*) AS n FROM users WHERE parent_account_id = $1 AND status <> 'DELETED'`, [mid]);
      expect(m.sub_account_count).toBe(live);
      if (m.status === 'DELETED') expect(live).toBe(0);
    }
    expect(outcomes.size).toBeGreaterThanOrEqual(1);
    await expectConsistent();
  });

  it('race: deleting a sub-account while its owner creates another keeps the counter exact at the cap', async () => {
    await setSetting('maxSubAccountsPerAccount', 2);
    for (let i = 0; i < 15; i += 1) {
      const root = await kit.mkUser();
      const a = (await create(root)).user.id;
      await create(root);
      await Promise.allSettled([kit.users.softDelete(a), create(root), create(root)]);
      expect(await counterOf(root)).toBeLessThanOrEqual(2);
    }
    await expectConsistent();
  });

  // ------------------------------------------------------------------ invites + service
  describe('invites and the owner / admin service', () => {
    const passwordsSeen: string[] = [];
    let svc: SubAccountsService;
    const resetMail = jest.fn(async (_e: string) => true);
    const mkOwner = async () => {
      const id = await kit.mkUser({ roles: 'BUYER,SELLER' });
      return { id, email: `${id}@o.test`, roles: ['BUYER', 'SELLER'], status: 'ACTIVE' } as never as {
        id: string; email: string; roles: string[]; status: string;
      };
    };
    beforeAll(() => {
      svc = new SubAccountsService(
        kit.ds,
        kit.core,
        kit.settings,
        { hash: async (p: string) => (passwordsSeen.push(p), `hash:${p}`) } as never,
        { sendResetOtp: resetMail } as never,
        kit.audit,
        new SubAccountBudgetService(fakeRedis() as never, kit.settings),
      );
    });
    beforeEach(() => {
      passwordsSeen.length = 0;
      resetMail.mockReset();
      resetMail.mockResolvedValue(true);
    });

    const invite = async (owner: { id: string; email: string }) => {
      const res = await svc.createInvite(owner as never);
      return res.data;
    };

    it('INV-S6: an invite token is one-time: used twice (concurrently with two emails) one wins, the owner counter follows', async () => {
      for (let i = 0; i < 10; i += 1) {
        const owner = await mkOwner();
        const { token } = await invite(owner);
        const h = hashInviteToken(token);
        const res = await Promise.allSettled([
          kit.core.createFromInvite(h, { email: email(), passwordHash: 'h' }),
          kit.core.createFromInvite(h, { email: email(), passwordHash: 'h' }),
        ]);
        expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect((res.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: ErrorCode.SUB_ACCOUNT_INVITE_INVALID });
        expect(await counterOf(owner.id)).toBe(1);
        const [row] = await kit.ds.query('SELECT status, used_by_user_id, used_at FROM sub_account_invites WHERE token_hash = $1', [h]);
        expect(row.status).toBe('USED');
        expect(row.used_by_user_id).toBeTruthy();
        // a third, later use
        await expect(kit.core.createFromInvite(h, { email: email(), passwordHash: 'h' })).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_INVITE_INVALID });
      }
      await expectConsistent();
    });

    it('the invite is stored as a hash only; unknown, expired and revoked tokens give the same single error', async () => {
      const owner = await mkOwner();
      const { id, token, expiresAt } = await invite(owner);
      const [stored] = await kit.ds.query('SELECT * FROM sub_account_invites WHERE id = $1', [id]);
      expect(JSON.stringify(stored)).not.toContain(token);
      expect(stored.token_hash).toBe(hashInviteToken(token));
      expect(Math.abs(new Date(expiresAt).getTime() - (Date.now() + 7 * 86400_000))).toBeLessThan(60_000);
      const fail = (tok: string) => kit.core.createFromInvite(hashInviteToken(tok), { email: email(), passwordHash: 'h' });
      await expect(fail('nope')).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_INVITE_INVALID });
      await kit.ds.query(`UPDATE sub_account_invites SET expires_at = now() - interval '1 second' WHERE id = $1`, [id]);
      await expect(fail(token)).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_INVITE_INVALID });
      await expect(kit.core.assertInviteUsable(hashInviteToken(token))).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_INVITE_INVALID });
      const second = await invite(owner);
      await svc.revokeInvite(owner as never, second.id);
      await expect(fail(second.token)).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_INVITE_INVALID });
      expect(await counterOf(owner.id)).toBe(0);
    });

    it('a failed registration (cap full, duplicate email) leaves the invite usable', async () => {
      await setSetting('maxSubAccountsPerAccount', 1);
      const owner = await mkOwner();
      await create(owner.id);
      const { token } = await invite(owner);
      const h = hashInviteToken(token);
      await expect(kit.core.createFromInvite(h, { email: email(), passwordHash: 'h' })).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_LIMIT });
      const status = async () => (await kit.ds.query('SELECT status FROM sub_account_invites WHERE token_hash = $1', [h]))[0].status;
      expect(await status()).toBe('PENDING');
      await setSetting('maxSubAccountsPerAccount', 5);
      const taken = email();
      await create(owner.id, { email: taken });
      await expect(kit.core.createFromInvite(h, { email: taken, passwordHash: 'h' })).rejects.toMatchObject({ code: ErrorCode.EMAIL_ALREADY_IN_USE });
      expect(await status()).toBe('PENDING');
      const ok = await kit.core.createFromInvite(h, { email: email(), passwordHash: 'h', fullName: 'Via link' });
      expect(ok.parentId).toBe(owner.id);
      expect(await status()).toBe('USED');
      const [log] = await auditRows('user.sub_account.create', ok.user.id);
      expect(log.meta).toMatchObject({ path: 'INVITE', inviteId: ok.inviteId, parentAccountId: owner.id });
      await expectConsistent();
    });

    it('create / list / revoke invites: bound on open invites, no token in lists, nobody revokes another owner\'s invite', async () => {
      const a = await mkOwner();
      const b = await mkOwner();
      const first = await invite(a);
      const bs = await invite(b);
      expect(await auditRows('user.sub_account.invite.create', first.id)).toHaveLength(1); // every invite is audited
      await expect(svc.revokeInvite(a as never, bs.id)).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_INVITE_NOT_FOUND });
      const list = await svc.listInvites(a as never, { page: 1, pageSize: 20 });
      expect(list.data.items).toHaveLength(1);
      expect(JSON.stringify(list)).not.toContain(first.token);
      expect(list.data.items[0]).not.toHaveProperty('token');
      expect(list.data.items[0]).not.toHaveProperty('tokenHash');
      expect(list.data.items[0].status).toBe('PENDING');
      await kit.ds.query(`UPDATE sub_account_invites SET expires_at = now() - interval '1 hour' WHERE id = $1`, [first.id]);
      expect((await svc.listInvites(a as never, { page: 1, pageSize: 20 })).data.items[0].status).toBe('EXPIRED');
      expect((await svc.revokeInvite(a as never, first.id)).data.changed).toBe(true);
      const again = await svc.revokeInvite(a as never, first.id);
      expect(again.data).toMatchObject({ changed: false, status: 'REVOKED' });
      expect((await auditRows('user.sub_account.invite.revoke', first.id))).toHaveLength(1); // audited once
      // the bound: 100 open invites, the 101st is refused (concurrently too)
      const c = await mkOwner();
      const made = await Promise.allSettled(Array.from({ length: 110 }, () => svc.createInvite(c as never)));
      expect(made.filter((r) => r.status === 'fulfilled')).toHaveLength(100);
      expect((made.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: ErrorCode.SUB_ACCOUNT_INVITE_LIMIT });
    });

    it('owner / admin creation: no password is returned or logged, a random never-seen password is hashed, the reset code is requested', async () => {
      const owner = await mkOwner();
      const res = await svc.createByOwner(owner as never, { email: ' New@Example.com ', fullName: 'N' });
      expect(res.data).toMatchObject({ email: 'new@example.com', parentAccountId: owner.id, rootAccountId: owner.id, depth: 1, setupMailSent: true });
      expect(Object.keys(res.data).join()).not.toMatch(/password|hash/i);
      expect(JSON.stringify(res.data)).not.toContain('hash:');
      expect(passwordsSeen).toHaveLength(1);
      expect(passwordsSeen[0]).toMatch(/^[0-9a-f]{64}$/);
      expect(resetMail).toHaveBeenCalledWith('new@example.com');
      await svc.createByOwner(owner as never, { email: email() });
      expect(passwordsSeen[0]).not.toBe(passwordsSeen[1]);
      // a mail failure does not undo the creation
      resetMail.mockRejectedValueOnce(new Error('smtp down'));
      const r3 = await svc.createByOwner(owner as never, { email: email() });
      expect(r3.data.setupMailSent).toBe(false);
      // the per-e-mail hourly cap can swallow the mail WITHOUT an error: setupMailSent must say so
      resetMail.mockResolvedValueOnce(false);
      expect((await svc.createByOwner(owner as never, { email: email() })).data.setupMailSent).toBe(false);
      expect(await counterOf(owner.id)).toBe(4);
      // admin on behalf of another account, reason audited
      const target = await mkOwner();
      const adm = { id: randomUUID(), email: 'adm@a.test' };
      const a = await svc.createByAdmin(adm as never, target.id, { email: email(), reason: 'migration from old system' });
      const [log] = await auditRows('admin.user.sub_account.create', a.data.id);
      expect(log).toMatchObject({ actor_id: adm.id, reason: 'migration from old system' });
      await expect(svc.createByAdmin(adm as never, randomUUID(), { email: email(), reason: 'xxx' })).rejects.toMatchObject({ code: ErrorCode.USER_NOT_FOUND });
    });

    it('lists: the owner sees only his own live direct children (IDOR: no id in the route); admin tree / root are bounded', async () => {
      await setSetting('maxSubAccountDepth', 6);
      const a = await mkOwner();
      const b = await mkOwner();
      const a1 = (await create(a.id)).user.id;
      const a2 = (await create(a.id)).user.id;
      const a11 = (await create(a1)).user.id;
      await create(b.id);
      const dead = (await create(a.id)).user.id;
      await kit.users.softDelete(dead);
      const mine = await svc.listMine(a as never, { page: 1, pageSize: 10 });
      expect(mine.data.map((i) => i.id).sort()).toEqual([a1, a2].sort());
      // the counters live in `meta`: the global response interceptor keeps only `data` (the list) and `meta`
      expect(mine.meta).toMatchObject({ total: 2, subAccountCount: 2, cap: 100, pendingCount: 0 });
      const page2 = await svc.listMine(a as never, { page: 2, pageSize: 1 });
      expect(page2.data).toHaveLength(1);
      const tree = await svc.tree(a.id, { maxDepth: 5, limit: 50 });
      expect(tree.data.items.map((i) => [i.id, i.depth])).toEqual(expect.arrayContaining([[a1, 1], [a2, 1], [a11, 2]]));
      expect(tree.data.items).toHaveLength(3);
      expect(tree.data.truncated).toBe(false);
      expect((await svc.tree(a.id, { maxDepth: 1, limit: 50 })).data.items).toHaveLength(2);
      const cut = await svc.tree(a.id, { maxDepth: 5, limit: 2 });
      expect(cut.data.items).toHaveLength(2);
      expect(cut.data.truncated).toBe(true);
      expect((await svc.rootOf(a11)).data).toMatchObject({ rootAccountId: a.id, parentAccountId: a1, depth: 2, isSubAccount: true });
      expect((await svc.rootOf(a.id)).data).toMatchObject({ rootAccountId: a.id, parentAccountId: null, depth: 0, isSubAccount: false });
      await expect(svc.tree(randomUUID(), { maxDepth: 2, limit: 5 })).rejects.toMatchObject({ code: ErrorCode.USER_NOT_FOUND });
      await expect(svc.rootOf(randomUUID())).rejects.toMatchObject({ code: ErrorCode.USER_NOT_FOUND });
    });
  });
});

