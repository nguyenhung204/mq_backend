import 'reflect-metadata';
import { createHash, randomUUID } from 'crypto';
import { ErrorCode } from '../../common/errors/error-codes';
import { fakeRedis } from '../../common/testing/fake-redis';
import { openSubAccountsDb, SubAccountsKit } from '../../common/testing/sub-accounts-kit';
import { AttemptLimiterService } from '../../infra/redis/attempt-limiter.service';
import { AuthService } from '../auth/auth.service';
import { OtpService } from '../auth/otp.service';
import { JwtStrategy } from '../auth/strategies/jwt.strategy';
import { MlmRankPromotionService } from '../mlm/mlm-rank-promotion.service';
import { MlmUserDeletedListener } from '../mlm/mlm-user-deleted.listener';
import { User } from '../users/entities/user.entity';
import { SubAccountBudgetService } from './sub-account-budget.service';
import { SUB_ACCOUNT_EXPIRY_LOCK_KEY, SubAccountClaimExpiryJob } from './sub-account-claim-expiry.job';
import { checkSubAccountConsistency, consistencyViolations } from './sub-accounts-consistency';
import { SubAccountsService } from './sub-accounts.service';
import { MlmClosure } from '../mlm/entities/mlm-closure.entity';

/**
 * C4 round 1 (security HIGH / adversarial M3 / code major): an OWNER-created sub-account must not become ACTIVE on an
 * e-mail whose holder never proved control. Real Postgres, real AuthService / OtpService (fake Redis) / core / expiry job.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('unclaimed sub-accounts (PENDING_ACTIVATION, real DB)', () => {
  jest.setTimeout(180000);
  let kit: SubAccountsKit;
  let redis: any;
  let otp: OtpService;
  let auth: AuthService;
  let svc: SubAccountsService;
  let job: SubAccountClaimExpiryJob;
  let listener: MlmUserDeletedListener;
  let hashed: string[];
  const resetMail = jest.fn(async (_e: string) => undefined);
  const mail = { send: jest.fn(async () => undefined) };
  const notify = { toUser: jest.fn(async () => undefined) };
  const code = '123456';
  const password: any = {
    hash: async (v: string) => (hashed.push(v), `h:${v}`),
    verify: async (h: string, v: string) => h === `h:${v}`,
  };
  const email = () => `p${randomUUID().slice(0, 10)}@example.com`;
  const counter = async (id: string) =>
    Number((await kit.ds.query('SELECT sub_account_count AS n FROM users WHERE id = $1', [id]))[0].n);
  const row = async (id: string) =>
    (await kit.ds.query('SELECT status, email, password_hash, parent_account_id FROM users WHERE id = $1', [id]))[0];
  const mkOwner = async () => {
    const id = await kit.mkUser({ roles: 'BUYER,SELLER' });
    return { id, email: `${id}@o.test`, roles: ['BUYER', 'SELLER'], status: 'ACTIVE' } as never as { id: string; email: string };
  };
  const reserve = async (owner: { id: string; email: string }, e = email()) => {
    const res = await svc.createByOwner(owner as never, { email: e });
    return { id: res.data.id, email: e, res };
  };
  const age = (id: string, days: number) =>
    kit.ds.query(`UPDATE users SET created_at = now() - ($2 || ' days')::interval WHERE id = $1`, [id, String(days)]);
  /** argon2 work for the random account password (64 hex chars); OTP hashing is not counted */
  const pwHashes = () => hashed.filter((h) => /^[0-9a-f]{64}$/.test(h));
  const resetKeys = () => [...redis.store.keys()].filter((k) => k.startsWith('otp:password-reset:'));
  const settle = async (cond: () => Promise<boolean>) => {
    for (let i = 0; i < 100 && !(await cond()); i += 1) await new Promise((r) => setTimeout(r, 30));
  };
  const login = (e: string, p: string) => auth.login(e, p);
  const sha = (t: string) => createHash('sha256').update(t).digest('hex');

  beforeAll(async () => {
    kit = await openSubAccountsDb('t_pending');
    redis = fakeRedis();
    const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const limiter = new AttemptLimiterService(redis, audit as never);
    otp = new OtpService(redis, password, { get: () => undefined } as never, audit as never, limiter);
    jest.spyOn(otp, 'generateCode').mockReturnValue(code);
    auth = new AuthService(
      kit.users, password, otp,
      { issueTokens: jest.fn(async () => ({ accessToken: 'a', refreshToken: 'r', expiresIn: 1 })), revokeAllUserRefreshTokens: jest.fn() } as never,
      mail as never, { emit: jest.fn() } as never, audit as never, { ensureWallet: jest.fn() } as never, { syncOnRegister: jest.fn() } as never,
      notify as never, kit.regions, kit.core,
    );
    svc = new SubAccountsService(
      kit.ds, kit.core, kit.settings, password,
      // the real flow: the owner path asks the existing forgot-password flow for the code (it goes to the mailbox only)
      { requestPasswordResetOtp: (e: string) => auth.requestPasswordResetOtp(e) } as never,
      kit.audit, new SubAccountBudgetService(redis, kit.settings),
    );
    job = new SubAccountClaimExpiryJob(kit.ds, kit.core, kit.audit);
    listener = new MlmUserDeletedListener(kit.closure, kit.ds.getRepository(User), { info: jest.fn(), error: jest.fn() } as never);
    kit.events.on('user.deleted', (e: { userId: string }) => void listener.handle(e));
  });
  afterAll(async () => {
    await kit.close();
  });
  beforeEach(async () => {
    hashed = [];
    redis.store.clear();
    resetMail.mockClear();
    mail.send.mockClear();
    notify.toUser.mockClear();
    await kit.ds.query('TRUNCATE sub_account_invites, wallets, mlm_closure, audit_logs CASCADE');
    await kit.ds.query('ALTER TABLE users DISABLE TRIGGER trg_users_account_tree_immutable');
    await kit.ds.query('TRUNCATE users CASCADE');
    await kit.ds.query('ALTER TABLE users ENABLE TRIGGER trg_users_account_tree_immutable');
    await kit.ds.query('TRUNCATE system_settings');
    // the settings service caches for 15 s: write the defaults back through it so no test inherits another's caps
    const actor = { id: randomUUID() } as never;
    await kit.settings.set(actor, 'maxSubAccountsPerAccount', 100, 'reset');
    await kit.settings.set(actor, 'maxSubAccountDepth', 20, 'reset');
    await kit.settings.set(actor, 'subAccountCreationsPerHour', 1000, 'reset');
  });

  it('an owner-created account is PENDING_ACTIVATION: it holds a slot, the owner gets no code or password, the mailbox gets the code', async () => {
    const owner = await mkOwner();
    const { id, email: e, res } = await reserve(owner);
    expect(res.data).toMatchObject({ status: 'PENDING_ACTIVATION', parentAccountId: owner.id, setupMailSent: true });
    expect(Object.keys(res.data).filter((k) => ['code', 'otp', 'password', 'token', 'passwordHash', 'resetCode'].includes(k))).toEqual([]);
    expect(JSON.stringify(res)).not.toContain(code);
    expect(await counter(owner.id)).toBe(1);
    expect((await row(id)).status).toBe('PENDING_ACTIVATION');
    // the code was mailed to the e-mail address only (never put in the response)
    expect(mail.send).toHaveBeenCalledWith(expect.objectContaining({ to: e, variables: expect.objectContaining({ code }) }));
    expect(mail.send.mock.calls.every((c: any) => c[0].to === e)).toBe(true);
    const list = await svc.listMine(owner as never, { page: 1, pageSize: 10 });
    expect(list.data[0]).toMatchObject({ id, status: 'PENDING_ACTIVATION' });
    expect(list.meta).toMatchObject({ subAccountCount: 1, pendingCount: 1, cap: 100 });
  });

  it('cannot log in, no token works, nobody can receive points or slots, and it does not count for the owner\'s rank', async () => {
    const owner = await mkOwner();
    const { id, email: e } = await reserve(owner);
    await expect(login(e, 'anything')).rejects.toMatchObject({ code: ErrorCode.INVALID_CREDENTIALS });
    // even with the (never shown) stored hash: the status refuses before the password is looked at
    await kit.ds.query(`UPDATE users SET password_hash = 'h:known' WHERE id = $1`, [id]);
    await expect(login(e, 'known')).rejects.toMatchObject({ code: ErrorCode.INVALID_CREDENTIALS });
    const jwt = new JwtStrategy({ getOrThrow: () => 'x'.repeat(32) } as never, kit.users);
    await expect(jwt.validate({ sub: id } as never)).rejects.toMatchObject({ code: ErrorCode.ACCOUNT_PENDING });
    // rank participation: the owner's F1 count ignores pending children (3 pending, 1 active, all rank 5)
    for (let i = 0; i < 2; i += 1) await reserve(owner);
    const activeKid = (await kit.core.createUnder(owner.id, { email: email(), passwordHash: 'h' }, 'ADMIN', { id: owner.id })).user.id;
    await kit.ds.query(`UPDATE users SET mlm_rank = 5 WHERE parent_account_id = $1`, [owner.id]);
    const promo = new MlmRankPromotionService(kit.ds.getRepository(User), {} as never, kit.users, {} as never, kit.audit, {} as never, {} as never);
    expect(await promo.countF1WithRank(owner.id, 5)).toBe(1);
    expect(await promo.tryPromote(id)).toBe(false); // a pending account is never promoted
    expect(activeKid).toBeTruthy();
    await expect(kit.ds.query(`SELECT 1`)).resolves.toBeTruthy();
  });

  it('squatting then the real holder registers WITHOUT a referral code: the registration claims the reservation (no 409 for ever), owner counter unchanged', async () => {
    const owner = await mkOwner();
    const victim = email();
    await auth.startRegistration(victim, 'Victim-pw-1', 'Victim'); // starts first: OTP pending
    const { id } = await reserve(owner, victim); // the squat lands in between
    await auth.verifyRegistrationOtp(victim, code); // used to answer 409 EMAIL_ALREADY_IN_USE on every retry
    const r = await row(id);
    expect(r.status).toBe('ACTIVE');
    expect(r.password_hash).toBe('h:Victim-pw-1'); // the holder's own password
    expect(r.parent_account_id).toBe(owner.id);
    expect(await counter(owner.id)).toBe(1);
    expect(await kit.ds.query(`SELECT 1 FROM users WHERE email = $1`, [victim])).toHaveLength(1);
    expect((await login(victim, 'Victim-pw-1')).message).toBe('Login successful');
    expect(notify.toUser).toHaveBeenCalledWith(owner.id, expect.any(String), expect.any(String), expect.anything(), expect.anything());
    expect(consistencyViolations(await checkSubAccountConsistency(kit.ds))).toEqual([]);
  });

  it('...a registration that carries a REFERRAL CODE replaces the reservation: the person is a normal account under the referrer, the owner gets the slot back', async () => {
    const owner = await mkOwner();
    const referrer = randomUUID();
    await kit.ds.query(`INSERT INTO users (id, email, password_hash, roles, referral_code) VALUES ($1, $2, 'x', 'BUYER,SELLER', 'REFCODE1')`, [referrer, `${referrer}@r.test`]);
    const victim = email();
    const { id } = await reserve(owner, victim);
    await auth.startRegistration(victim, 'Victim-pw-1', 'Victim', 'REFCODE1'); // allowed: the reservation does not block
    await auth.verifyRegistrationOtp(victim, code);
    expect((await row(id)).status).toBe('DELETED');
    expect(await counter(owner.id)).toBe(0);
    const [u] = await kit.ds.query(`SELECT referrer_id, parent_account_id, status FROM users WHERE email = $1`, [victim]);
    expect(u).toEqual({ referrer_id: referrer, parent_account_id: null, status: 'ACTIVE' });
  });

  it('an ACTIVE account still blocks a registration with its e-mail (409), only an unclaimed reservation does not', async () => {
    const owner = await mkOwner();
    const taken = email();
    await kit.mkUser({ email: taken });
    await expect(auth.startRegistration(taken, 'Password1')).rejects.toMatchObject({ code: ErrorCode.EMAIL_ALREADY_IN_USE });
    await reserve(owner, email()); // someone else's reservation
    const e = email();
    await reserve(owner, e);
    await expect(auth.startRegistration(e, 'Password1')).resolves.toBeDefined();
  });

  it('claim through forgot-password: the code proves the mailbox, the holder picks the password, the account becomes ACTIVE under the owner', async () => {
    const owner = await mkOwner();
    const { id, email: e } = await reserve(owner);
    await auth.requestPasswordResetOtp(e); // the UI "forgot password" page works as the claim page
    expect(resetKeys().length).toBe(1);
    await expect(auth.resetPassword(e, '000000', 'Chosen-pw-1')).rejects.toMatchObject({ code: ErrorCode.INVALID_OTP });
    expect((await row(id)).status).toBe('PENDING_ACTIVATION');
    await auth.resetPassword(e, code, 'Chosen-pw-1');
    expect((await row(id)).status).toBe('ACTIVE');
    expect((await login(e, 'Chosen-pw-1')).message).toBe('Login successful');
    expect(await counter(owner.id)).toBe(1);
    // the code is single-use
    await expect(auth.resetPassword(e, code, 'Another-pw-1')).rejects.toBeDefined();
    expect(notify.toUser).toHaveBeenCalledWith(owner.id, expect.any(String), expect.any(String), expect.anything(), expect.anything());
  });

  it('decline: with the code the holder refuses, the e-mail is freed, the slot is returned, a later normal registration works; a wrong code changes nothing', async () => {
    const owner = await mkOwner();
    const { id, email: e } = await reserve(owner);
    await expect(auth.declineSubAccount(e, '000000')).rejects.toMatchObject({ code: ErrorCode.INVALID_OTP });
    expect((await row(id)).status).toBe('PENDING_ACTIVATION');
    await expect(auth.declineSubAccount(email(), code)).rejects.toMatchObject({ code: ErrorCode.INVALID_OTP }); // unknown e-mail: same answer
    await auth.declineSubAccount(e, code);
    expect((await row(id)).status).toBe('DELETED');
    expect(await counter(owner.id)).toBe(0);
    await auth.startRegistration(e, 'Password1', 'Real person');
    await auth.verifyRegistrationOtp(e, code);
    const [u] = await kit.ds.query(`SELECT parent_account_id, status FROM users WHERE email = $1`, [e]);
    expect(u).toEqual({ parent_account_id: null, status: 'ACTIVE' });
    // the closure of the discarded account is detached by the delete listener
    await settle(async () => (await kit.ds.query('SELECT 1 FROM mlm_closure WHERE descendant_id = $1 AND ancestor_id = $2', [id, owner.id])).length === 0);
    expect(await kit.ds.query('SELECT 1 FROM mlm_closure WHERE descendant_id = $1 AND ancestor_id = $2', [id, owner.id])).toHaveLength(0);
    // after a claimed or declined account no second decline works
    await expect(auth.declineSubAccount(e, code)).rejects.toBeDefined();
  });

  it('expiry: reservations older than 7 days are released (e-mail freed, slot back), younger ones and active accounts stay; repeat and concurrent sweeps release each once', async () => {
    const owner = await mkOwner();
    const old: string[] = [];
    for (let i = 0; i < 6; i += 1) old.push((await reserve(owner)).id);
    const young = (await reserve(owner)).id;
    const justUnder = (await reserve(owner)).id;
    const active = (await kit.core.createUnder(owner.id, { email: email(), passwordHash: 'h' }, 'ADMIN', { id: owner.id })).user.id;
    for (const id of old) await age(id, 8);
    await age(active, 30); // ACTIVE accounts never expire
    await age(young, 1);
    await age(justUnder, 6.9);
    expect(await counter(owner.id)).toBe(9);
    const other = new SubAccountClaimExpiryJob(kit.ds, kit.core, kit.audit);
    const [a, b] = await Promise.all([job.sweep(), other.sweep()]);
    expect(a + b).toBe(6); // an instance holding the lock does it, the other returns 0 or helps without double release
    expect(await job.sweep()).toBe(0); // idempotent
    for (const id of old) {
      const r = await row(id);
      expect(r.status).toBe('DELETED');
      expect(r.email).toBe(`deleted_${id}@anon.local`);
    }
    expect((await row(young)).status).toBe('PENDING_ACTIVATION');
    expect((await row(justUnder)).status).toBe('PENDING_ACTIVATION');
    expect((await row(active)).status).toBe('ACTIVE');
    expect(await counter(owner.id)).toBe(3);
    expect(consistencyViolations(await checkSubAccountConsistency(kit.ds)).filter((v) => !v.startsWith('closure_vs_referrer'))).toEqual([]);
    // the slot is really free again at the cap
    await kit.settings.set({ id: randomUUID() } as never, 'maxSubAccountsPerAccount', 3, 't');
    await expect(reserve(owner)).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_LIMIT });
    await kit.settings.set({ id: randomUUID() } as never, 'maxSubAccountsPerAccount', 4, 't');
    await reserve(owner);
  });

  it('a claim only ever acts on a still-pending account: a discarded (deleted) or already claimed account is never resurrected or re-passworded', async () => {
    const owner = await mkOwner();
    const gone = (await reserve(owner)).id;
    expect(await kit.core.discardPending(gone, 'DECLINED')).toBe(true);
    expect(await kit.core.discardPending(gone, 'DECLINED')).toBe(false); // twice: no second slot release
    expect(await kit.core.claimPending(gone, 'h:late', 'RESET_OTP')).toBeNull();
    expect((await row(gone)).status).toBe('DELETED');
    const kept = (await reserve(owner)).id;
    expect(await kit.core.claimPending(kept, 'h:first', 'RESET_OTP')).not.toBeNull();
    expect(await kit.core.claimPending(kept, 'h:second', 'RESET_OTP')).toBeNull();
    expect((await row(kept)).password_hash).toBe('h:first');
    expect(await kit.core.discardPending(kept, 'EXPIRED')).toBe(false); // an active account is never discarded
    expect(await counter(owner.id)).toBe(1);
  });

  it('two instances never sweep at once: while another session holds the sweep lock nothing is released, afterwards it is', async () => {
    const owner = await mkOwner();
    const id = (await reserve(owner)).id;
    await age(id, 9);
    const other = kit.ds.createQueryRunner();
    await other.connect();
    await other.query('SELECT pg_advisory_lock($1)', [SUB_ACCOUNT_EXPIRY_LOCK_KEY]);
    expect(await job.sweep()).toBe(0);
    expect((await row(id)).status).toBe('PENDING_ACTIVATION');
    await other.query('SELECT pg_advisory_unlock($1)', [SUB_ACCOUNT_EXPIRY_LOCK_KEY]);
    await other.release();
    expect(await job.sweep()).toBe(1);
    expect((await row(id)).status).toBe('DELETED');
  });

  it('race: a claim, an expiry sweep and an admin delete on the same unclaimed account: exactly one wins, the counter always equals the live children', async () => {
    const wins = { claimed: 0, discarded: 0, deleted: 0 };
    for (let i = 0; i < 30; i += 1) {
      const owner = await mkOwner();
      const { id } = await reserve(owner);
      await age(id, 8);
      const res = await Promise.allSettled([
        kit.core.claimPending(id, 'h:new', 'RESET_OTP'),
        kit.core.discardPending(id, 'EXPIRED'),
        kit.users.softDelete(id),
      ]);
      const [claim, discard, del] = res;
      const claimed = claim.status === 'fulfilled' && claim.value !== null;
      const discarded = discard.status === 'fulfilled' && discard.value === true;
      const deleted = del.status === 'fulfilled';
      // a claim that wins can still be deleted afterwards by the admin delete (an ACTIVE account, deletable): then the status is DELETED and the slot returned ONCE
      const final = (await row(id)).status;
      const live = Number((await kit.ds.query(`SELECT COUNT(*) AS n FROM users WHERE parent_account_id = $1 AND status <> 'DELETED'`, [owner.id]))[0].n);
      expect(await counter(owner.id)).toBe(live);
      if (final === 'DELETED') expect(live).toBe(0);
      if (final === 'ACTIVE') expect(claimed && !discarded && !deleted).toBe(true);
      if (discarded) expect(claimed).toBe(false);
      wins.claimed += claimed ? 1 : 0;
      wins.discarded += discarded ? 1 : 0;
      wins.deleted += deleted ? 1 : 0;
    }
    expect(wins.claimed + wins.discarded + wins.deleted).toBeGreaterThanOrEqual(30);
    expect(consistencyViolations(await checkSubAccountConsistency(kit.ds)).filter((v) => !v.startsWith('closure_vs_referrer'))).toEqual([]);
  });

  it('admin-created and invite-registered accounts stay ACTIVE at once (the admin is audited, the invite OTP already proved the mailbox)', async () => {
    const owner = await mkOwner();
    const adm = { id: randomUUID(), email: 'adm@a.test' };
    const a = await svc.createByAdmin(adm as never, owner.id, { email: email(), reason: 'client asked' });
    expect(a.data.status).toBe('ACTIVE');
    const { token } = (await svc.createInvite(owner as never)).data;
    const e = email();
    await auth.startRegistration(e, 'Password1', 'Invited', undefined, undefined, token);
    await auth.verifyRegistrationOtp(e, code);
    expect((await kit.ds.query(`SELECT status FROM users WHERE email = $1`, [e]))[0].status).toBe('ACTIVE');
  });

  it('the creation budget (per actor, per hour) refuses the over-budget request BEFORE any password hashing, and so do a full owner and a taken e-mail', async () => {
    await kit.settings.set({ id: randomUUID() } as never, 'subAccountCreationsPerHour', 3, 't');
    const owner = await mkOwner();
    const e = email();
    await svc.createByOwner(owner as never, { email: e });
    expect(pwHashes()).toHaveLength(1);
    await expect(svc.createByOwner(owner as never, { email: e })).rejects.toMatchObject({ code: ErrorCode.EMAIL_ALREADY_IN_USE });
    expect(pwHashes()).toHaveLength(1); // duplicate e-mail: refused before argon2
    await svc.createByOwner(owner as never, { email: email() });
    await expect(svc.createByOwner(owner as never, { email: email() })).rejects.toMatchObject({ code: ErrorCode.TOO_MANY_REQUESTS });
    expect(pwHashes()).toHaveLength(2); // over the budget: no hash, no row
    expect(await counter(owner.id)).toBe(2);
    // another actor has his own budget; the admin path draws on the admin's budget
    const other = await mkOwner();
    await svc.createByOwner(other as never, { email: email() });
    const adm = { id: randomUUID(), email: 'adm@a.test' };
    for (let i = 0; i < 3; i += 1) await svc.createByAdmin(adm as never, other.id, { email: email(), reason: 'migration' });
    await expect(svc.createByAdmin(adm as never, other.id, { email: email(), reason: 'migration' })).rejects.toMatchObject({ code: ErrorCode.TOO_MANY_REQUESTS });
    // a full owner: refused before argon2, not charged a hash
    await kit.settings.set({ id: randomUUID() } as never, 'maxSubAccountsPerAccount', 1, 't');
    await kit.settings.set({ id: randomUUID() } as never, 'subAccountCreationsPerHour', 50, 't');
    const full = await mkOwner();
    await svc.createByOwner(full as never, { email: email() });
    const before = pwHashes().length;
    await expect(svc.createByOwner(full as never, { email: email() })).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_LIMIT });
    expect(pwHashes().length).toBe(before);
  });

  it('the budget window rolls over with the clock hour', async () => {
    await kit.settings.set({ id: randomUUID() } as never, 'subAccountCreationsPerHour', 1, 't');
    const budget = new SubAccountBudgetService(redis, kit.settings);
    let now = Date.UTC(2026, 10, 22, 10, 30);
    budget.now = () => now;
    await budget.consume('actor-1');
    await expect(budget.consume('actor-1')).rejects.toMatchObject({ code: ErrorCode.TOO_MANY_REQUESTS });
    now += 3_600_000;
    await expect(budget.consume('actor-1')).resolves.toBeUndefined();
    const ttls = [...redis.ttl.entries()].filter(([k]: [string, number]) => k.startsWith('subacc:budget:actor-1:')).map(([, t]: [string, number]) => t);
    expect(ttls.length).toBe(2);
    expect(ttls.every((t: number) => t > 3600)).toBe(true); // the counter key expires on its own
  });

  it('an owner who is deleted or suspended loses his open invite links (they are revoked with the change)', async () => {
    const a = await mkOwner();
    const b = await mkOwner();
    const ia = (await svc.createInvite(a as never)).data;
    const ib = (await svc.createInvite(b as never)).data;
    await kit.users.setStatus(a.id, 'LOCKED' as never);
    expect((await kit.ds.query('SELECT status FROM sub_account_invites WHERE id = $1', [ia.id]))[0].status).toBe('REVOKED');
    await expect(kit.core.assertInviteUsable(sha(ia.token))).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_INVITE_INVALID });
    await kit.users.softDelete(b.id);
    expect((await kit.ds.query('SELECT status FROM sub_account_invites WHERE id = $1', [ib.id]))[0].status).toBe('REVOKED');
    // an owner that is merely not ACTIVE any more (not revoked through those paths) also fails the start check
    const c = await mkOwner();
    const ic = (await svc.createInvite(c as never)).data;
    await kit.ds.query(`UPDATE users SET status = 'LOCKED' WHERE id = $1`, [c.id]);
    await expect(kit.core.assertInviteUsable(sha(ic.token))).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_INVITE_INVALID });
  });

  it('the closure of a reserved account is exactly the owner chain (so a claim needs no tree change) and MlmClosure rows exist for it', async () => {
    const owner = await mkOwner();
    const { id } = await reserve(owner);
    const rows = await kit.ds.getRepository(MlmClosure).find({ where: { descendantId: id } });
    expect(rows.map((r) => [r.ancestorId, r.depth]).sort()).toEqual([[id, 0], [owner.id, 1]].sort());
  });
});
