import 'reflect-metadata';
import { createHash, randomUUID } from 'crypto';
import { ErrorCode } from '../../common/errors/error-codes';
import { fakeRedis } from '../../common/testing/fake-redis';
import { openSubAccountsDb, SubAccountsKit } from '../../common/testing/sub-accounts-kit';
import { MlmOpsService } from '../mlm/mlm-ops.service';
import { MlmUserDeletedListener } from '../mlm/mlm-user-deleted.listener';
import { User } from '../users/entities/user.entity';
import { SubAccountBudgetService } from './sub-account-budget.service';
import { SubAccountsService } from './sub-accounts.service';

/**
 * C4 review round 1, on real Postgres: M1 (the user.deleted listener under the tree lock), L2 (setReferrer errors and the
 * audited previous referrer), and the test gaps the adversarial mutation run found (A06, B04, J02, J04, J05).
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('C4 round 1 fixes (real DB)', () => {
  jest.setTimeout(240000);
  let kit: SubAccountsKit;
  let listener: MlmUserDeletedListener;
  const email = () => `r${randomUUID().slice(0, 12)}@example.com`;
  const admin = (id: string) => ({ id, email: `${id}@a.test` });
  const mk = (parent: string) =>
    kit.core.createUnder(parent, { email: email(), passwordHash: 'h' }, 'ADMIN', admin(parent));
  const sha = (t: string) => createHash('sha256').update(t).digest('hex');

  beforeAll(async () => {
    kit = await openSubAccountsDb('t_round1');
    listener = new MlmUserDeletedListener(kit.closure, kit.ds.getRepository(User), { info: jest.fn(), error: jest.fn() } as never);
  });
  afterAll(async () => {
    await kit.close();
  });
  beforeEach(async () => {
    await kit.ds.query('TRUNCATE sub_account_invites, wallets, mlm_closure, audit_logs CASCADE');
    await kit.ds.query('ALTER TABLE users DISABLE TRIGGER trg_users_account_tree_immutable');
    await kit.ds.query('TRUNCATE users CASCADE');
    await kit.ds.query('ALTER TABLE users ENABLE TRIGGER trg_users_account_tree_immutable');
    await kit.ds.query('TRUNCATE system_settings');
    const actor = { id: randomUUID() } as never;
    await kit.settings.set(actor, 'maxSubAccountsPerAccount', 100, 'reset');
    await kit.settings.set(actor, 'maxSubAccountDepth', 20, 'reset');
  });

  // ------------------------------------------------------------------ M1
  it('M1: deleting an ordinary account while sub-accounts are created below it leaves no stale closure ancestor (0 of 60 rounds)', async () => {
    let stale = 0;
    for (let round = 0; round < 60; round += 1) {
      const a = await kit.mkUser();
      const n0 = await kit.mkUser({ referrerId: a });
      const n1 = await kit.mkUser({ referrerId: n0 });
      const kids = await Promise.all([
        ...Array.from({ length: 4 }, () => mk(n1)),
        listener.handle({ userId: n0 }).then(() => null),
      ]);
      const created = kids.filter((k): k is NonNullable<typeof k> => k !== null).map((k) => k.user.id);
      const anc = async (id: string) =>
        new Set<string>(
          (await kit.ds.query('SELECT ancestor_id FROM mlm_closure WHERE descendant_id = $1 AND depth > 0', [id])).map(
            (r: { ancestor_id: string }) => r.ancestor_id,
          ),
        );
      const n1Anc = await anc(n1);
      for (const k of created) {
        const kAnc = await anc(k);
        // a new child holds exactly its parent and the parent's CURRENT ancestors, whichever side of the detach it landed on
        const expected = new Set([n1, ...n1Anc]);
        if (kAnc.size !== expected.size || [...kAnc].some((x) => !expected.has(x))) stale += 1;
      }
      // referrer_id of the child is its owner, and the closure rows of the owner agree with referrer_id
      for (const k of created) {
        expect((await kit.ds.query('SELECT referrer_id, parent_account_id FROM users WHERE id = $1', [k]))[0]).toEqual({ referrer_id: n1, parent_account_id: n1 });
      }
    }
    expect(stale).toBe(0);
  });

  it('M1: the listener detach and the referrer_id clean-up happen together (one transaction): a deleted user\'s direct downline never keeps a closure link to the old upline', async () => {
    const a = await kit.mkUser();
    const d = await kit.mkUser({ referrerId: a });
    const c = await kit.mkUser({ referrerId: d });
    await kit.ds.query(`UPDATE users SET status = 'DELETED' WHERE id = $1`, [d]);
    await listener.handle({ userId: d });
    expect((await kit.ds.query('SELECT referrer_id FROM users WHERE id = $1', [c]))[0].referrer_id).toBeNull();
    expect(await kit.ds.query('SELECT 1 FROM mlm_closure WHERE descendant_id = $1 AND ancestor_id = $2', [c, a])).toHaveLength(0);
    expect(await kit.ds.query('SELECT 1 FROM mlm_closure WHERE descendant_id = $1 AND ancestor_id = $2', [d, a])).toHaveLength(0);
    // the listener takes the exclusive tree lock: it waits for a creation that holds the shared one
    const m = kit.ds.createQueryRunner();
    await m.connect();
    await m.startTransaction();
    await m.query(`SELECT pg_advisory_xact_lock_shared(hashtext('mlm_tree'))`);
    let done = false;
    const p = listener.handle({ userId: d }).then(() => (done = true));
    await new Promise((r) => setTimeout(r, 300));
    expect(done).toBe(false);
    await m.commitTransaction();
    await m.release();
    await p;
    expect(done).toBe(true);
  });

  // ------------------------------------------------------------------ L2
  describe('mlm-ops setReferrer', () => {
    const adminUser = { id: randomUUID(), email: 'adm@a.test', roles: ['SUPER_ADMIN'] } as never;
    const ops = (over: Record<string, unknown> = {}) => {
      const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
      const o = new MlmOpsService(
        { findByIdOrFail: (id: string) => kit.users.findByIdOrFail(id), findById: (id: string) => kit.users.findById(id), ...over } as never,
        kit.closure,
        { toUser: jest.fn() } as never,
        audit as never,
        kit.ds,
      );
      return { o, audit };
    };

    it('the audited previous referrer is read inside the lock, not from the stale pre-read', async () => {
      const r1 = await kit.mkUser();
      const r2 = await kit.mkUser();
      const x = await kit.mkUser({ referrerId: r1 });
      const { o, audit } = ops({
        // a stale copy taken before somebody else moved the user
        findByIdOrFail: async (id: string) => ({ ...(await kit.users.findByIdOrFail(id)), referrerId: 'stale-referrer' }),
      });
      await o.setReferrer(adminUser, x, r2);
      const call = audit.info.mock.calls.find((c) => c[0].action === 'admin.mlm.referrer.set')!;
      expect(call[0].meta).toMatchObject({ previousReferrerId: r1, referrerId: r2 });
    });

    it('H04: ten concurrent moves on a 4-connection pool all finish (a move holding the lock never needs a second connection)', async () => {
      const targets = await Promise.all(Array.from({ length: 3 }, () => kit.mkUser()));
      const movers = await Promise.all(Array.from({ length: 10 }, () => kit.mkUser()));
      const { o } = ops();
      const res = await Promise.all(movers.map((m, i) => o.setReferrer(adminUser, m, targets[i % 3])));
      expect(res).toHaveLength(10);
      for (const [i, m] of movers.entries()) {
        expect((await kit.ds.query('SELECT referrer_id FROM users WHERE id = $1', [m]))[0].referrer_id).toBe(targets[i % 3]);
      }
    });

    it('a cycle is a 400 REFERRER_INVALID; a target deleted inside the window is REFERRER_NOT_FOUND; a deadlock or lost connection is NOT mapped to a client error', async () => {
      const a = await kit.mkUser();
      const b = await kit.mkUser({ referrerId: a });
      const { o } = ops();
      await expect(o.setReferrer(adminUser, a, b)).rejects.toMatchObject({ code: ErrorCode.REFERRER_INVALID });
      // the target exists for the pre-check and is gone by the time the lock is held
      const target = await kit.mkUser();
      const stale = ops({ findById: async () => ({ id: target, status: 'ACTIVE' }) });
      await kit.ds.query(`UPDATE users SET status = 'DELETED' WHERE id = $1`, [target]);
      const victim = await kit.mkUser();
      await expect(stale.o.setReferrer(adminUser, victim, target)).rejects.toMatchObject({ code: ErrorCode.REFERRER_NOT_FOUND });
      // an infrastructure failure inside the transaction keeps its identity
      const boom = Object.assign(new Error('deadlock detected'), { code: '40P01' });
      const spy = jest.spyOn(kit.closure, 'reparent').mockRejectedValueOnce(boom);
      const other = await kit.mkUser();
      await expect(o.setReferrer(adminUser, other, a)).rejects.toBe(boom);
      spy.mockRestore();
      expect((await kit.ds.query('SELECT referrer_id FROM users WHERE id = $1', [other]))[0].referrer_id).toBeNull(); // rolled back
    });
  });

  // ------------------------------------------------------------------ test gaps from the adversarial mutation run
  describe('invites', () => {
    let svc: SubAccountsService;
    beforeAll(() => {
      svc = new SubAccountsService(
        kit.ds, kit.core, kit.settings, { hash: async (p: string) => p } as never, { requestPasswordResetOtp: jest.fn() } as never, kit.audit,
        new SubAccountBudgetService(fakeRedis() as never, kit.settings),
      );
    });
    const owner = async () => {
      const id = await kit.mkUser({ roles: 'BUYER,SELLER' });
      return { id, email: `${id}@o.test` } as never as { id: string; email: string };
    };

    it('A06: 300 racers at one owner (three rounds) never leave more than 100 open invites', async () => {
      for (let round = 0; round < 3; round += 1) {
        const o = await owner();
        const res = await Promise.allSettled(Array.from({ length: 300 }, () => svc.createInvite(o as never)));
        expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(100);
        expect(
          Number((await kit.ds.query(`SELECT COUNT(*) AS n FROM sub_account_invites WHERE parent_id = $1 AND status = 'PENDING'`, [o.id]))[0].n),
        ).toBe(100);
      }
    });

    it('B04: a USED or revoked token no longer passes the registration-start check', async () => {
      const o = await owner();
      const { token, id } = (await svc.createInvite(o as never)).data;
      await expect(kit.core.assertInviteUsable(sha(token))).resolves.toBeUndefined();
      await kit.core.createFromInvite(sha(token), { email: email(), passwordHash: 'h' });
      await expect(kit.core.assertInviteUsable(sha(token))).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_INVITE_INVALID });
      const second = (await svc.createInvite(o as never)).data;
      await svc.revokeInvite(o as never, second.id);
      await expect(kit.core.assertInviteUsable(sha(second.token))).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_INVITE_INVALID });
      expect(id).toBeTruthy();
    });
  });

  describe('schema constraints', () => {
    it('J02: the invite token hash is unique', async () => {
      const o = await kit.mkUser();
      const ins = (h: string) =>
        kit.ds.query(`INSERT INTO sub_account_invites (parent_id, token_hash, created_by, expires_at) VALUES ($1, $2, $1, now() + interval '1 day')`, [o, h]);
      await ins('h'.repeat(64));
      await expect(ins('h'.repeat(64))).rejects.toThrow(/uq_sub_account_invites_token_hash|duplicate key/);
    });

    it('J04: an account cannot be its own owner (CHECK on insert)', async () => {
      const id = randomUUID();
      await expect(
        kit.ds.query(`INSERT INTO users (id, email, password_hash, roles, parent_account_id) VALUES ($1, $2, 'x', 'BUYER', $1)`, [id, email()]),
      ).rejects.toThrow(/chk_users_not_own_parent/);
    });

    it('J05: an owner row with sub-accounts cannot be hard-deleted (FK RESTRICT), and the invite FK refuses a missing owner', async () => {
      const root = await kit.mkUser();
      await mk(root);
      await expect(kit.ds.query('DELETE FROM users WHERE id = $1', [root])).rejects.toThrow(/fk_users_parent_account|fk_users_root_account|foreign key/);
      await expect(
        kit.ds.query(`INSERT INTO sub_account_invites (parent_id, token_hash, created_by, expires_at) VALUES ($1, $2, $1, now())`, [randomUUID(), 'z'.repeat(64)]),
      ).rejects.toThrow(/fk_sub_account_invites_parent|foreign key/);
    });
  });
});
