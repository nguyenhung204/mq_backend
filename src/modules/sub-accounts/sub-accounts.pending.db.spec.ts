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
      { sendResetOtp: (e: string) => auth.sendResetOtp(e) } as never,
      kit.audit, new SubAccountBudgetService(redis, kit.settings),
    );
    job = new SubAccountClaimExpiryJob(kit.ds, kit.core, kit.audit);
    listener = new MlmUserDeletedListener(kit.closure, kit.ds.getRepository(User), { info: jest.fn(), error: jest.fn() } as never);
    // the handler returns its promise on purpose: emitAsync awaits it (the discard path must not fan out listener work)
    kit.events.on('user.deleted', ((e: { userId: string }) => listener.handle(e)) as never);
    kit.events.on('user.deleted', ((e: { email?: string }) => otp.onUserDeleted(e)) as never); // what the OtpService @OnEvent does in the app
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
    expect(mail.send).toHaveBeenCalledWith(expect.objectContaining({ template: 'SUB_ACCOUNT_CLAIM', to: e, variables: expect.objectContaining({ code }) }));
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

  it('squatting then the real holder registers (no referral code): the reservation is DISCARDED, the person is a normal account, never silently the owner\'s sub-account', async () => {
    const owner = await mkOwner();
    const victim = email();
    await auth.startRegistration(victim, 'Victim-pw-1', 'Victim'); // starts first: OTP pending
    const { id } = await reserve(owner, victim); // the squat lands in between
    notify.toUser.mockClear();
    await auth.verifyRegistrationOtp(victim, code); // used to answer 409 EMAIL_ALREADY_IN_USE on every retry
    expect((await row(id)).status).toBe('DELETED');
    expect(await counter(owner.id)).toBe(0); // slot back
    const [u] = await kit.ds.query(`SELECT id, status, parent_account_id, referrer_id, root_account_id, password_hash FROM users WHERE email = $1`, [victim]);
    expect(u).toMatchObject({ status: 'ACTIVE', parent_account_id: null, referrer_id: null, password_hash: 'h:Victim-pw-1' });
    expect(u.root_account_id).toBe(u.id);
    expect(u.id).not.toBe(id);
    expect((await login(victim, 'Victim-pw-1')).message).toBe('Login successful');
    expect(notify.toUser).not.toHaveBeenCalled(); // the owner is not told he gained anybody
    expect(consistencyViolations(await checkSubAccountConsistency(kit.ds)).filter((v) => !v.startsWith('closure_vs_referrer'))).toEqual([]);
  });

  it('a registration that FAILS leaves the reservation exactly as it was (disabled region, referrer deleted meanwhile, e-mail race)', async () => {
    const owner = await mkOwner();
    const victim = email();
    const { id } = await reserve(owner, victim);
    const refId = randomUUID();
    await kit.ds.query(`INSERT INTO users (id, email, password_hash, roles, referral_code) VALUES ($1, $2, 'x', 'BUYER,SELLER', 'GONEREF1')`, [refId, `${refId}@r.test`]);
    // 1. region switched off between start and verify
    await auth.startRegistration(victim, 'Password1', 'V', undefined, 'VN');
    await kit.ds.query(`UPDATE regions SET enabled = false WHERE code = 'VN'`);
    await expect(auth.verifyRegistrationOtp(victim, code)).rejects.toMatchObject({ code: ErrorCode.REGION_INVALID });
    await kit.ds.query(`UPDATE regions SET enabled = true WHERE code = 'VN'`);
    expect((await row(id)).status).toBe('PENDING_ACTIVATION');
    expect(await counter(owner.id)).toBe(1);
    // 2. the referrer was deleted between start and verify
    await auth.startRegistration(victim, 'Password1', 'V', 'GONEREF1');
    await kit.ds.query(`UPDATE users SET status = 'DELETED' WHERE id = $1`, [refId]);
    await expect(auth.verifyRegistrationOtp(victim, code)).rejects.toMatchObject({ code: ErrorCode.REFERRER_NOT_FOUND });
    expect((await row(id)).status).toBe('PENDING_ACTIVATION');
    expect(await counter(owner.id)).toBe(1);
    // 3. a failure INSIDE the creation transaction rolls the discard back too
    await auth.startRegistration(victim, 'Password1', 'V');
    const wallet = jest.spyOn(kit.wallet, 'ensureWallet');
    (auth as unknown as { walletLedger: { ensureWallet: jest.Mock } }).walletLedger.ensureWallet = jest.fn().mockRejectedValueOnce(new Error('boom'));
    await expect(auth.verifyRegistrationOtp(victim, code)).rejects.toThrow('boom');
    wallet.mockRestore();
    expect((await row(id)).status).toBe('PENDING_ACTIVATION');
    expect(await counter(owner.id)).toBe(1);
    expect(await kit.ds.query(`SELECT 1 FROM users WHERE email = $1`, [victim])).toHaveLength(1); // still just the reservation
  });

  it('an INVITE registration for an e-mail another owner has reserved succeeds and discards that reservation (no 409 until expiry); a failed one keeps it', async () => {
    const squatter = await mkOwner();
    const inviter = await mkOwner();
    const victim = email();
    const { id } = await reserve(squatter, victim);
    const { token } = (await svc.createInvite(inviter as never)).data;
    await auth.startRegistration(victim, 'Password1', 'Invited', undefined, undefined, token);
    await auth.verifyRegistrationOtp(victim, code);
    expect((await row(id)).status).toBe('DELETED');
    expect(await counter(squatter.id)).toBe(0);
    const [u] = await kit.ds.query(`SELECT status, parent_account_id FROM users WHERE email = $1`, [victim]);
    expect(u).toEqual({ status: 'ACTIVE', parent_account_id: inviter.id });
    // failed: the inviter is full, so the registration refuses and the other owner's reservation survives
    await kit.settings.set({ id: randomUUID() } as never, 'maxSubAccountsPerAccount', 1, 't');
    const full = await mkOwner();
    await kit.core.createUnder(full.id, { email: email(), passwordHash: 'h' }, 'ADMIN', { id: full.id });
    const v2 = email();
    const r2 = await reserve(squatter, v2);
    const t2 = (await svc.createInvite(full as never)).data.token;
    await auth.startRegistration(v2, 'Password1', 'Invited', undefined, undefined, t2);
    await expect(auth.verifyRegistrationOtp(v2, code)).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_LIMIT });
    expect((await row(r2.id)).status).toBe('PENDING_ACTIVATION');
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
    // this owner cannot reserve the same address again at once (no instant re-creation + mail)
    await expect(svc.createByOwner(owner as never, { email: e })).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_DECLINED_RECENTLY });
    await expect(svc.createByOwner(owner as never, { email: e.toUpperCase() })).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_DECLINED_RECENTLY });
    const ttl = [...kit.redis.ttl.entries()].filter(([k]: [string, number]) => k.startsWith('subacc:declined:')).map(([, t]: [string, number]) => t);
    expect(ttl.length).toBeGreaterThanOrEqual(1); // (other tests leave their own markers in the shared fake Redis)
    expect(ttl.every((t: number) => t === 168 * 3600)).toBe(true);
    await svc.createByOwner(owner as never, { email: email() }); // another address is fine
    const other = await mkOwner();
    await svc.createByOwner(other as never, { email: e }); // and so is another owner: the person only refused THIS owner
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

  // ------------------------------------------------------------------ round 2
  it('the claim mail names the owner (his name, else his e-mail with the local part masked)', async () => {
    const named = await mkOwner();
    await kit.ds.query(`UPDATE users SET full_name = 'Ann Owner' WHERE id = $1`, [named.id]);
    const e1 = email();
    await reserve(named, e1);
    expect(mail.send).toHaveBeenLastCalledWith(expect.objectContaining({ template: 'SUB_ACCOUNT_CLAIM', to: e1, variables: expect.objectContaining({ ownerName: 'Ann Owner' }) }));
    const anon = await mkOwner();
    await kit.ds.query(`UPDATE users SET email = 'secret.person@example.com' WHERE id = $1`, [anon.id]);
    const e2 = email();
    await reserve({ ...anon, email: 'secret.person@example.com' }, e2);
    const vars = (mail.send.mock.calls[mail.send.mock.calls.length - 1] as any)[0].variables;
    expect(vars.ownerName).toBe('s***@example.com');
    expect(JSON.stringify(vars)).not.toContain('secret.person');
  });

  it('setupMailSent is false when the per-e-mail cap swallowed the mail (no error is raised)', async () => {
    const owner = await mkOwner();
    jest.spyOn(otp, 'allowCodeRequest').mockResolvedValueOnce({ allowed: false, firstThrottle: false } as never);
    const res = await svc.createByOwner(owner as never, { email: email() });
    expect(res.data.setupMailSent).toBe(false);
    expect(mail.send).not.toHaveBeenCalled();
    expect(res.data.status).toBe('PENDING_ACTIVATION');
  });

  it('a reservation of a SUSPENDED owner cannot be claimed (it expires normally); it can again once the owner is active', async () => {
    const owner = await mkOwner();
    const { id, email: e } = await reserve(owner);
    await kit.ds.query(`UPDATE users SET status = 'LOCKED' WHERE id = $1`, [owner.id]);
    await auth.requestPasswordResetOtp(e);
    await expect(auth.resetPassword(e, code, 'Chosen-pw-1')).rejects.toMatchObject({ code: ErrorCode.INVALID_OTP });
    expect((await row(id)).status).toBe('PENDING_ACTIVATION');
    await kit.ds.query(`UPDATE users SET status = 'ACTIVE' WHERE id = $1`, [owner.id]);
    await auth.requestPasswordResetOtp(e);
    await auth.resetPassword(e, code, 'Chosen-pw-1');
    expect((await row(id)).status).toBe('ACTIVE');
  });

  describe('admin lock / unlock / discard of an unclaimed account', () => {
    it('lock, unlock and any status change are refused with 409 ACCOUNT_PENDING_ACTIVATION and change nothing; an unknown id is still 404', async () => {
      const owner = await mkOwner();
      const { id } = await reserve(owner);
      for (const status of ['LOCKED', 'ACTIVE']) {
        await expect(kit.users.setStatus(id, status as never)).rejects.toMatchObject({ code: ErrorCode.ACCOUNT_PENDING_ACTIVATION });
        expect((await row(id)).status).toBe('PENDING_ACTIVATION');
      }
      await expect(kit.users.setStatus(randomUUID(), 'LOCKED' as never)).rejects.toMatchObject({ code: ErrorCode.USER_NOT_FOUND });
      // ordinary accounts still lock and unlock
      const plain = await kit.mkUser();
      expect((await kit.users.setStatus(plain, 'LOCKED' as never)).status).toBe('LOCKED');
      expect((await kit.users.setStatus(plain, 'ACTIVE' as never)).status).toBe('ACTIVE');
    });

    it('the admin discards a pending row explicitly: reason audited, slot and e-mail freed; an active or unknown account is refused', async () => {
      const owner = await mkOwner();
      const { id, email: e } = await reserve(owner);
      const adm = { id: randomUUID(), email: 'adm@a.test' };
      const out = await svc.adminDiscard(adm as never, id, 'owner asked by phone');
      expect(out.data).toMatchObject({ id, status: 'DISCARDED', subAccountSlotReleased: true });
      expect((await row(id)).status).toBe('DELETED');
      expect(await counter(owner.id)).toBe(0);
      const [log] = (await kit.ds.query(`SELECT actor_id, reason, meta FROM audit_logs WHERE action = 'admin.user.sub_account.discard' AND resource_id = $1`, [id]));
      expect(log).toMatchObject({ actor_id: adm.id, reason: 'owner asked by phone', meta: expect.objectContaining({ reason: 'ADMIN_DISCARD', parentAccountId: owner.id }) });
      // the same owner is held back from reserving this address again
      await expect(svc.createByOwner(owner as never, { email: e })).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_DECLINED_RECENTLY });
      await expect(svc.adminDiscard(adm as never, id, 'again')).rejects.toMatchObject({ code: ErrorCode.USER_NOT_FOUND });
      const active = (await kit.core.createUnder(owner.id, { email: email(), passwordHash: 'h' }, 'ADMIN', { id: owner.id })).user.id;
      await expect(svc.adminDiscard(adm as never, active, 'no')).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_NOT_PENDING });
      await expect(svc.adminDiscard(adm as never, randomUUID(), 'no')).rejects.toMatchObject({ code: ErrorCode.USER_NOT_FOUND });
    });

    it('the admin and CS lists can select PENDING_ACTIVATION', async () => {
      const owner = await mkOwner();
      const { id } = await reserve(owner);
      await kit.core.createUnder(owner.id, { email: email(), passwordHash: 'h' }, 'ADMIN', { id: owner.id });
      const list = await kit.users.listCustomers({ status: 'PENDING_ACTIVATION' as never, page: 1, pageSize: 50 });
      expect(list.items.map((u) => u.id)).toEqual([id]);
    });
  });

  it('a pending account can never be a referrer (setReferrer refuses it) and never receives REFERRAL', async () => {
    const { MlmOpsService } = await import('../mlm/mlm-ops.service');
    const owner = await mkOwner();
    const { id } = await reserve(owner);
    const target = await kit.mkUser();
    const ops = new MlmOpsService(kit.users, kit.closure, { toUser: jest.fn() } as never, kit.audit, kit.ds);
    const admin = { id: randomUUID(), email: 'a@a.test', roles: ['SUPER_ADMIN'] } as never;
    await expect(ops.setReferrer(admin, target, id)).rejects.toMatchObject({ code: ErrorCode.REFERRER_INVALID });
    expect((await kit.ds.query('SELECT referrer_id FROM users WHERE id = $1', [target]))[0].referrer_id).toBeNull();
    // the target turns pending between the pre-check and the lock: the in-lock check refuses too
    const stale = new MlmOpsService({ ...kit.users, findByIdOrFail: (i: string) => kit.users.findByIdOrFail(i), findById: async () => ({ id, status: 'ACTIVE' }) } as never, kit.closure, { toUser: jest.fn() } as never, kit.audit, kit.ds);
    await expect(stale.setReferrer(admin, target, id)).rejects.toMatchObject({ code: ErrorCode.REFERRER_INVALID });
  });

  describe('owner withdraw', () => {
    it('the owner withdraws his own unclaimed sub-account: slot and e-mail freed, audited; others\' accounts and unknown ids are 404, a confirmed one is 409', async () => {
      const a = await mkOwner();
      const b = await mkOwner();
      const { id, email: e } = await reserve(a);
      const bs = (await reserve(b)).id;
      await expect(svc.withdraw(b as never, id)).rejects.toMatchObject({ code: ErrorCode.USER_NOT_FOUND }); // not his
      await expect(svc.withdraw(a as never, randomUUID())).rejects.toMatchObject({ code: ErrorCode.USER_NOT_FOUND });
      expect((await row(id)).status).toBe('PENDING_ACTIVATION');
      const out = await svc.withdraw(a as never, id);
      expect(out.data).toMatchObject({ id, status: 'WITHDRAWN', subAccountSlotReleased: true });
      expect((await row(id)).status).toBe('DELETED');
      expect(await counter(a.id)).toBe(0);
      expect(await counter(b.id)).toBe(1);
      expect((await row(bs)).status).toBe('PENDING_ACTIVATION');
      await expect(svc.withdraw(a as never, id)).rejects.toMatchObject({ code: ErrorCode.USER_NOT_FOUND }); // twice
      const [log] = await kit.ds.query(`SELECT actor_id, meta FROM audit_logs WHERE action = 'user.sub_account.discard' AND resource_id = $1`, [id]);
      expect(log).toMatchObject({ actor_id: a.id, meta: expect.objectContaining({ reason: 'WITHDRAWN' }) });
      // a corrected (different) address is fine at once; the SAME address is held back for this owner like after a decline
      await svc.createByOwner(a as never, { email: email() });
      await expect(svc.createByOwner(a as never, { email: e })).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_DECLINED_RECENTLY });
      const active = (await kit.core.createUnder(a.id, { email: email(), passwordHash: 'h' }, 'ADMIN', { id: a.id })).user.id;
      await expect(svc.withdraw(a as never, active)).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_NOT_PENDING });
      // a plain account that is nobody's sub-account is a 404, not a 409 (no oracle)
      const plain = await kit.mkUser();
      await expect(svc.withdraw(a as never, plain)).rejects.toMatchObject({ code: ErrorCode.USER_NOT_FOUND });
    });

    it('withdraw racing a claim: exactly one wins and the counter stays exact', async () => {
      for (let i = 0; i < 20; i += 1) {
        const owner = await mkOwner();
        const { id } = await reserve(owner);
        const [w, c] = await Promise.allSettled([svc.withdraw(owner as never, id), kit.core.claimPending(id, 'h:x')]);
        const claimed = c.status === 'fulfilled' && c.value !== null;
        expect([w.status === 'fulfilled', claimed].filter(Boolean)).toHaveLength(1);
        expect(await counter(owner.id)).toBe(claimed ? 1 : 0);
      }
    });
  });

  describe('expiry sweep robustness', () => {
    it('a row that keeps failing is skipped and reported; the rows after it are still released in the same sweep and the next one', async () => {
      const owner = await mkOwner();
      const ids: string[] = [];
      for (let i = 0; i < 6; i += 1) ids.push((await reserve(owner)).id);
      for (const [i, id] of ids.entries()) await age(id, 20 - i); // ids[0] is the oldest: the poison row is FIRST
      const real = kit.core.discardPending.bind(kit.core);
      const spy = jest.spyOn(kit.core, 'discardPending').mockImplementation(async (uid, ...rest) => {
        if (uid === ids[0]) throw new Error('boom');
        return real(uid, ...rest);
      });
      const warn = jest.spyOn(kit.audit, 'warn');
      const released = await job.sweep();
      expect(released).toBe(5);
      expect((await row(ids[0])).status).toBe('PENDING_ACTIVATION');
      for (const id of ids.slice(1)) expect((await row(id)).status).toBe('DELETED');
      expect(warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'user.sub_account.expire', outcome: 'failure', resourceId: ids[0] }));
      expect(await job.sweep()).toBe(0); // retried, still failing, still nothing else starved
      spy.mockRestore();
      expect(await job.sweep()).toBe(1); // once it works, it is released
      expect(await counter(owner.id)).toBe(0);
    });

    it('a big sweep runs the delete listener one row at a time (never hundreds of transactions at once)', async () => {
      const owner = await mkOwner();
      const ids: string[] = [];
      for (let i = 0; i < 25; i += 1) ids.push((await reserve(owner)).id);
      for (const id of ids) await age(id, 9);
      let running = 0;
      let peak = 0;
      const handler = async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 15));
        running -= 1;
      };
      kit.events.on('user.deleted', handler as never);
      try {
        expect(await job.sweep()).toBe(25);
      } finally {
        kit.events.off('user.deleted', handler as never);
      }
      expect(peak).toBe(1);
      expect(await counter(owner.id)).toBe(0);
    });
  });

  // ------------------------------------------------------------------ round 3
  describe('the claim code dies with the reservation (adversarial R3-1)', () => {
    const resetKey = (e: string) => `otp:password-reset:${e}`;

    it('deterministic repro: a stale claim code does NOT reset the password of the NEW account that replaced the reservation', async () => {
      const owner = await mkOwner();
      const victim = email();
      const { id } = await reserve(owner, victim); // the claim code is mailed (stored in Redis)
      expect(redis.store.has(resetKey(victim))).toBe(true);
      const stale = JSON.parse(redis.store.get(resetKey(victim))!);
      expect(stale.userId).toBe(id); // the code is bound to the reservation's account
      await auth.startRegistration(victim, 'Real-pw-1', 'Real');
      await auth.verifyRegistrationOtp(victim, code); // discards the reservation, registers a normal account
      expect(redis.store.has(resetKey(victim))).toBe(false); // the discard dropped the code
      // even if the code were still around (put it back, as it was issued), it is bound to the old account
      redis.store.set(resetKey(victim), JSON.stringify(stale));
      await expect(auth.resetPassword(victim, code, 'Evil-pw-1')).rejects.toMatchObject({ code: ErrorCode.INVALID_OTP });
      expect((await login(victim, 'Real-pw-1')).message).toBe('Login successful'); // the new account's password is unchanged
      await expect(login(victim, 'Evil-pw-1')).rejects.toBeDefined();
    });

    it('a code issued for an ACTIVE account is refused once that row is no longer active (the write is one conditional UPDATE)', async () => {
      const id = await kit.mkUser({ email: email() });
      const e = (await kit.ds.query('SELECT email FROM users WHERE id = $1', [id]))[0].email as string;
      await auth.requestPasswordResetOtp(e);
      await kit.ds.query(`UPDATE users SET status = 'LOCKED' WHERE id = $1`, [id]);
      await expect(auth.resetPassword(e, code, 'Another-pw-1')).rejects.toMatchObject({ code: ErrorCode.INVALID_OTP });
      expect((await row(id)).password_hash).toBe('x');
      // the conditional write itself: a row that is not ACTIVE is never written
      expect(await kit.users.updatePasswordHashIfActive(id, 'h:late')).toBe(false);
      // the row stops being ACTIVE between the read and the write: the answer is a refusal, the code is not consumed
      await kit.ds.query(`UPDATE users SET status = 'ACTIVE' WHERE id = $1`, [id]);
      await auth.requestPasswordResetOtp(e);
      const lost = jest.spyOn(kit.users, 'updatePasswordHashIfActive').mockResolvedValueOnce(false);
      await expect(auth.resetPassword(e, code, 'Another-pw-1')).rejects.toMatchObject({ code: ErrorCode.INVALID_OTP });
      lost.mockRestore();
      expect(redis.store.has(`otp:password-reset:${e}`)).toBe(true);
      await kit.ds.query(`UPDATE users SET status = 'LOCKED' WHERE id = $1`, [id]);
      await kit.ds.query(`UPDATE users SET status = 'ACTIVE' WHERE id = $1`, [id]);
      await auth.requestPasswordResetOtp(e);
      await auth.resetPassword(e, code, 'Another-pw-1');
      expect((await row(id)).password_hash).toBe('h:Another-pw-1');
    });

    it('every way a reservation ends drops its claim code: admin discard, owner withdraw, expiry, registration, invite registration, admin delete event, decline', async () => {
      const owner = await mkOwner();
      const adm = { id: randomUUID(), email: 'adm@a.test' };
      const has = (e: string) => redis.store.has(resetKey(e));
      // admin discard
      let r = await reserve(owner);
      expect(has(r.email)).toBe(true);
      await svc.adminDiscard(adm as never, r.id, 'cleanup');
      expect(has(r.email)).toBe(false);
      // owner withdraw
      r = await reserve(owner);
      await svc.withdraw(owner as never, r.id);
      expect(has(r.email)).toBe(false);
      // expiry
      r = await reserve(owner);
      await age(r.id, 9);
      await job.sweep();
      expect(has(r.email)).toBe(false);
      // registration replaces it
      r = await reserve(owner);
      await auth.startRegistration(r.email, 'Password1', 'N');
      await auth.verifyRegistrationOtp(r.email, code);
      expect(has(r.email)).toBe(false);
      // invite registration replaces it
      const inviter = await mkOwner();
      r = await reserve(owner);
      const { token } = (await svc.createInvite(inviter as never)).data;
      await auth.startRegistration(r.email, 'Password1', 'N', undefined, undefined, token);
      await auth.verifyRegistrationOtp(r.email, code);
      expect(has(r.email)).toBe(false);
      // an admin / staff delete announces the e-mail on the delete event
      r = await reserve(owner);
      expect(has(r.email)).toBe(true);
      await kit.events.emitAsync('user.deleted', { userId: r.id, email: r.email, actorId: adm.id });
      expect(has(r.email)).toBe(false);
      // decline
      r = await reserve(owner);
      await auth.declineSubAccount(r.email, code);
      expect(has(r.email)).toBe(false);
    });

    /**
     * The legal outcomes of one round, defined exactly. R = the claim-code reset answered 200; D = the discard-type operation really
     * discarded or replaced the reservation. Note what D is NOT: the expiry sweep call `discardPending` RESOLVES with `false` when the
     * row was already claimed (a normal "nothing to do" answer, not a discard), and withdraw / admin discard REJECT on a row that is no
     * longer pending. An earlier version of this oracle took "the promise did not reject" for "the discard succeeded", which flagged
     * the legal sequence "claim first, expiry finds nothing" as a violation (only when the claim happened to win, i.e. under load).
     *   legal 1: R and not D: the reservation is the live ACTIVE account, with the chosen password, the only holder of the e-mail
     *   legal 2: D and not R: the reservation is DELETED, nothing carries the claimed password; for a registration exactly one other
     *            live account holds the e-mail with the registration's password
     *   illegal: R and D together, neither, or R with a row that is not ACTIVE
     */
    it('race: a claim-code reset against a discard (withdraw / admin discard / expiry / registration), 320 rounds with both orders forced: only the two legal outcomes', async () => {
      const adm = { id: randomUUID(), email: 'adm@a.test' };
      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const tally = { claimFirst: 0, discardFirst: 0 };
      for (let i = 0; i < 320; i += 1) {
        const owner = await mkOwner();
        const { id, email: e } = await reserve(owner);
        const kind = i % 4;
        if (kind === 3) await auth.startRegistration(e, 'Real-pw-1', 'Real'); // the registration OTP is mailed before the race
        if (kind === 2) await age(id, 9);
        const ops = [
          () => svc.withdraw(owner as never, id).then(() => true),
          () => svc.adminDiscard(adm as never, id, 'race').then(() => true),
          () => kit.core.discardPending(id, 'EXPIRED'), // true = discarded, false = nothing to do
          () => auth.verifyRegistrationOtp(e, code).then(() => true),
        ];
        // force both orders: in half of the rounds the operation starts 25 ms later (the claim has finished by then), in the other half the reset does
        const resetFirst = Math.floor(i / 4) % 2 === 0;
        const [reset, other] = await Promise.allSettled([
          (async () => {
            if (!resetFirst) await sleep(25);
            return auth.resetPassword(e, code, 'Chosen-pw-1');
          })(),
          (async () => {
            if (resetFirst) await sleep(25);
            return ops[kind]();
          })(),
        ]);
        const R = reset.status === 'fulfilled';
        const D = other.status === 'fulfilled' && other.value === true;
        const resRow = await row(id);
        const holders = await kit.ds.query(`SELECT id, status, password_hash FROM users WHERE email = $1`, [e]);
        const ctx = JSON.stringify({ round: i, kind, resetFirst, R, D, other: other.status === 'fulfilled' ? other.value : String((other as PromiseRejectedResult).reason?.code ?? (other as PromiseRejectedResult).reason), resRow, holders });
        expect({ ctx, bothOrNeither: R !== D }).toEqual({ ctx, bothOrNeither: true }); // exactly one of the two happened
        if (R) {
          tally.claimFirst += 1;
          expect({ ctx, status: resRow.status, hash: resRow.password_hash, holders: holders.length }).toEqual({ ctx, status: 'ACTIVE', hash: 'h:Chosen-pw-1', holders: 1 });
        } else {
          tally.discardFirst += 1;
          expect({ ctx, status: resRow.status }).toEqual({ ctx, status: 'DELETED' });
          expect(await kit.ds.query(`SELECT 1 FROM users WHERE password_hash = 'h:Chosen-pw-1' AND (id = $1 OR email = $2)`, [id, e])).toHaveLength(0);
          if (kind === 3) {
            const live = holders.filter((h: { status: string }) => h.status !== 'DELETED');
            expect({ ctx, live: live.length, hash: live[0]?.password_hash }).toEqual({ ctx, live: 1, hash: 'h:Real-pw-1' });
            expect(live[0].id).not.toBe(id);
          }
        }
        // the owner's counter is exact whatever happened
        const liveKids = Number((await kit.ds.query(`SELECT COUNT(*) AS n FROM users WHERE parent_account_id = $1 AND status <> 'DELETED'`, [owner.id]))[0].n);
        expect({ ctx, counter: await counter(owner.id) }).toEqual({ ctx, counter: liveKids });
      }
      expect(tally.claimFirst + tally.discardFirst).toBe(320);
      // both orders really happened. The 25 ms head start is only a hint (under CPU load the other side can slip into the same
      // window, which is itself a legal outcome the per-round oracle above judges exactly), so the tally only has to show that
      // each order was seen a few times: a hard share of the 320 rounds would make this test depend on the machine's load.
      expect(tally.claimFirst).toBeGreaterThanOrEqual(5);
      expect(tally.discardFirst).toBeGreaterThanOrEqual(5);
    });

    it('the exact sequence the old oracle misjudged is legal: the claim wins first, then the expiry finds nothing and answers false (no discard, no error)', async () => {
      const owner = await mkOwner();
      const { id, email: e } = await reserve(owner);
      await age(id, 9);
      await auth.resetPassword(e, code, 'Chosen-pw-1'); // claim first
      expect(await kit.core.discardPending(id, 'EXPIRED')).toBe(false); // resolves, but nothing was discarded
      expect(await job.sweep()).toBe(0);
      expect((await row(id)).status).toBe('ACTIVE');
      expect(await counter(owner.id)).toBe(1);
    });
  });

  it('M24: an expiry sweep over MORE than 500 failing rows still releases the healthy rows behind them and reports each failure once', async () => {
    await kit.settings.set({ id: randomUUID() } as never, 'maxSubAccountsPerAccount', 2000, 't');
    const owner = await mkOwner();
    const bad: string[] = [];
    for (let i = 0; i < 520; i += 1) {
      bad.push((await kit.core.createUnder(owner.id, { email: email(), passwordHash: 'h' }, 'OWNER', { id: owner.id })).user.id);
    }
    await kit.ds.query(`UPDATE users SET created_at = now() - interval '30 days' WHERE id = ANY($1::uuid[])`, [bad]);
    const good: string[] = [];
    for (let i = 0; i < 3; i += 1) good.push((await kit.core.createUnder(owner.id, { email: email(), passwordHash: 'h' }, 'OWNER', { id: owner.id })).user.id);
    await kit.ds.query(`UPDATE users SET created_at = now() - interval '10 days' WHERE id = ANY($1::uuid[])`, [good]);
    const badSet = new Set(bad);
    const real = kit.core.discardPending.bind(kit.core);
    const spy = jest.spyOn(kit.core, 'discardPending').mockImplementation(async (uid, ...rest) => {
      if (badSet.has(uid)) throw new Error('boom');
      return real(uid, ...rest);
    });
    const warn = jest.spyOn(kit.audit, 'warn');
    warn.mockClear(); // the same spy may exist from an earlier test
    try {
      expect(await job.sweep()).toBe(3);
      expect(warn.mock.calls.filter((c) => (c[0] as { action: string }).action === 'user.sub_account.expire')).toHaveLength(520);
      for (const id of good) expect((await row(id)).status).toBe('DELETED');
      expect(spy.mock.calls.filter(([uid]) => badSet.has(uid))).toHaveLength(520); // each failing row tried once in the sweep
    } finally {
      spy.mockRestore();
      warn.mockRestore();
    }
  });

  it('setReferrer to a DELETED target is REFERRER_NOT_FOUND again (REFERRER_INVALID stays for the other refusals)', async () => {
    const { MlmOpsService } = await import('../mlm/mlm-ops.service');
    const ops = new MlmOpsService(kit.users, kit.closure, { toUser: jest.fn() } as never, kit.audit, kit.ds);
    const admin = { id: randomUUID(), email: 'a@a.test', roles: ['SUPER_ADMIN'] } as never;
    const gone = await kit.mkUser({ status: 'DELETED' });
    const locked = await kit.mkUser({ status: 'LOCKED' });
    const victim = await kit.mkUser();
    await expect(ops.setReferrer(admin, victim, gone)).rejects.toMatchObject({ code: ErrorCode.REFERRER_NOT_FOUND });
    await expect(ops.setReferrer(admin, victim, locked)).rejects.toMatchObject({ code: ErrorCode.REFERRER_INVALID });
    await expect(ops.setReferrer(admin, victim, randomUUID())).rejects.toMatchObject({ code: ErrorCode.REFERRER_NOT_FOUND });
  });

  // ------------------------------------------------------------------ round 4
  it('K02: decline needs a code issued for THIS reservation: a code bound to another account is refused and nothing changes', async () => {
    const owner = await mkOwner();
    const { id, email: e } = await reserve(owner);
    redis.store.set(`otp:password-reset:${e}`, JSON.stringify({ otpHash: `h:${code}`, userId: randomUUID() }));
    await expect(auth.declineSubAccount(e, code)).rejects.toMatchObject({ code: ErrorCode.INVALID_OTP });
    expect((await row(id)).status).toBe('PENDING_ACTIVATION');
    expect(await counter(owner.id)).toBe(1);
    // the code issued for it works
    await auth.requestPasswordResetOtp(e);
    await auth.declineSubAccount(e, code);
    expect((await row(id)).status).toBe('DELETED');
  });

  it('K04: a code record written before C4 (no account id) is still accepted for the account that holds the e-mail', async () => {
    const plain = await kit.mkUser({ email: email() });
    const e = (await kit.ds.query('SELECT email FROM users WHERE id = $1', [plain]))[0].email as string;
    await otp.savePasswordResetOtp(e, code); // legacy shape: no userId
    expect(JSON.parse(redis.store.get(`otp:password-reset:${e}`)!)).not.toHaveProperty('userId');
    await auth.resetPassword(e, code, 'Legacy-pw-1');
    expect((await row(plain)).password_hash).toBe('h:Legacy-pw-1');
    // ...and a record WITH an account id for another account is not
    await otp.savePasswordResetOtp(e, code, randomUUID());
    await expect(auth.resetPassword(e, code, 'Other-pw-1')).rejects.toMatchObject({ code: ErrorCode.INVALID_OTP });
    expect((await row(plain)).password_hash).toBe('h:Legacy-pw-1');
  });

  it('K13: an EXPIRY (and a registration that replaces the reservation) set no cooldown: the owner can reserve the same address again at once', async () => {
    const owner = await mkOwner();
    const { id, email: e } = await reserve(owner);
    await age(id, 9);
    expect(await job.sweep()).toBe(1);
    await svc.createByOwner(owner as never, { email: e }); // no 409 SUB_ACCOUNT_DECLINED_RECENTLY
    const r2 = await reserve(owner);
    await auth.startRegistration(r2.email, 'Password1', 'N');
    await auth.verifyRegistrationOtp(r2.email, code); // replaced by a registration
    await expect(svc.createByOwner(owner as never, { email: r2.email })).rejects.toMatchObject({ code: ErrorCode.EMAIL_ALREADY_IN_USE }); // taken by the new account, not by a cooldown
  });

  it('a Redis failure while setting the cooldown does not undo a committed discard or skip the clean-up (event first, cooldown best effort)', async () => {
    const owner = await mkOwner();
    const { id, email: e } = await reserve(owner);
    const order: string[] = [];
    const h = (async () => void order.push('event')) as never;
    kit.events.on('user.deleted', h);
    const spy = jest.spyOn(kit.core, 'markDeclined').mockImplementationOnce(async () => {
      order.push('cooldown');
      throw new Error('redis down');
    });
    const warn = jest.spyOn(kit.audit, 'warn');
    warn.mockClear();
    try {
      await svc.withdraw(owner as never, id); // must not throw
    } finally {
      kit.events.off('user.deleted', h);
      spy.mockRestore();
    }
    expect(order).toEqual(['event', 'cooldown']); // the closure clean-up / code drop came first
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'user.sub_account.cooldown_failed' }));
    expect((await row(id)).status).toBe('DELETED');
    expect(redis.store.has(`otp:password-reset:${e}`)).toBe(false);
    expect(await counter(owner.id)).toBe(0);
  });

  it('a FAILING user.deleted listener does not turn a committed discard into an error and does not skip the cooldown (reported as a warning)', async () => {
    const owner = await mkOwner();
    const { id } = await reserve(owner);
    const h = (async () => {
      throw new Error('listener blew up');
    }) as never;
    kit.events.on('user.deleted', h);
    const cooldown = jest.spyOn(kit.core, 'markDeclined');
    const warn = jest.spyOn(kit.audit, 'warn');
    warn.mockClear();
    try {
      await svc.withdraw(owner as never, id); // must not throw
    } finally {
      kit.events.off('user.deleted', h);
    }
    expect(cooldown).toHaveBeenCalledTimes(1); // the cooldown still ran
    cooldown.mockRestore();
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'user.sub_account.discard_listener_failed', reason: 'listener blew up' }));
    expect((await row(id)).status).toBe('DELETED');
    expect(await counter(owner.id)).toBe(0);
  });

  it('the cooldown answer is neutral: it does not say who removed the reservation', async () => {
    const owner = await mkOwner();
    const { id, email: e } = await reserve(owner);
    await svc.withdraw(owner as never, id);
    const err = (await svc.createByOwner(owner as never, { email: e }).catch((x: unknown) => x)) as { getResponse(): { error: { code: string; message: string } } };
    const body = err.getResponse().error;
    expect(body.code).toBe('SUB_ACCOUNT_DECLINED_RECENTLY');
    expect(body.message).not.toMatch(/person|declined a sub-account from you/i);
    expect(body.message).toMatch(/removed|withdrawn|discarded/i);
  });
});

