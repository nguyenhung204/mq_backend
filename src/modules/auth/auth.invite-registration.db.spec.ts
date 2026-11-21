import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { ErrorCode } from '../../common/errors/error-codes';
import { fakeRedis } from '../../common/testing/fake-redis';
import { openSubAccountsDb, SubAccountsKit } from '../../common/testing/sub-accounts-kit';
import { AttemptLimiterService } from '../../infra/redis/attempt-limiter.service';
import { SubAccountBudgetService } from '../sub-accounts/sub-account-budget.service';
import { SubAccountsService } from '../sub-accounts/sub-accounts.service';
import { checkSubAccountConsistency, consistencyViolations } from '../sub-accounts/sub-accounts-consistency';
import { AuthService } from './auth.service';
import { OtpService } from './otp.service';

/**
 * C4-3(c): registration through an invite link, end to end: the real AuthService + OtpService (fake Redis) + the real
 * creation transaction on Postgres. The token is checked at start, consumed at verify.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('registration with a sub-account invite (C4, real DB)', () => {
  jest.setTimeout(120000);
  let kit: SubAccountsKit;
  let redis: any;
  let otp: OtpService;
  let auth: AuthService;
  let invites: SubAccountsService;
  const mail = { send: jest.fn(async () => undefined) };
  const events = { emit: jest.fn() };
  const notify = { toUser: jest.fn(async () => undefined) };
  const tokens = { issueTokens: jest.fn(async () => ({ accessToken: 'a', refreshToken: 'r', expiresIn: 1 })) };
  const code = '123456';

  const mkOwner = async () => {
    const id = await kit.mkUser({ roles: 'BUYER,SELLER' });
    return { id, email: `${id}@o.test`, roles: ['BUYER', 'SELLER'], status: 'ACTIVE' } as never as { id: string; email: string };
  };
  const counter = async (id: string) =>
    Number((await kit.ds.query('SELECT sub_account_count AS n FROM users WHERE id = $1', [id]))[0].n);
  const pendingKeys = () => [...redis.store.keys()].filter((k) => k.startsWith('otp:register:'));
  const verify = (e: string) => auth.verifyRegistrationOtp(e, code);

  beforeAll(async () => {
    kit = await openSubAccountsDb('t_invreg');
    const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const password: any = { hash: async (v: string) => `h:${v}`, verify: async (h: string, v: string) => h === `h:${v}` };
    redis = fakeRedis();
    const limiter = new AttemptLimiterService(redis, audit as never);
    otp = new OtpService(redis, password, { get: () => undefined } as never, audit as never, limiter);
    jest.spyOn(otp, 'generateCode').mockReturnValue(code);
    const usersService = {
      existsBlockingRegistration: (e: string) => kit.ds.query(`SELECT 1 FROM users WHERE email = $1 AND status <> 'DELETED'`, [e]).then((r: unknown[]) => r.length > 0),
      findByReferralCode: async () => null,
      createBuyer: jest.fn(async (input: { email: string }) => {
        const id = randomUUID();
        await kit.ds.query(`INSERT INTO users (id, email, password_hash, roles) VALUES ($1, $2, 'x', 'BUYER')`, [id, input.email]);
        return { id, email: input.email, status: 'ACTIVE', roles: ['BUYER'] };
      }),
      toLoginProfile: () => ({}),
    };
    auth = new AuthService(
      usersService as never, password, otp, tokens as never, mail as never, events as never, audit as never,
      { ensureWallet: jest.fn() } as never, { syncOnRegister: jest.fn() } as never, notify as never,
      kit.regions, kit.core,
    );
    invites = new SubAccountsService(kit.ds, kit.core, kit.settings, password, { requestPasswordResetOtp: jest.fn() } as never, kit.audit, new SubAccountBudgetService(fakeRedis() as never, kit.settings));
  });
  afterAll(async () => {
    await kit.close();
  });
  beforeEach(async () => {
    redis.store.clear();
    mail.send.mockClear();
    notify.toUser.mockClear();
    await kit.ds.query('TRUNCATE sub_account_invites, wallets, mlm_closure, audit_logs CASCADE');
    await kit.ds.query('ALTER TABLE users DISABLE TRIGGER trg_users_account_tree_immutable');
    await kit.ds.query('TRUNCATE users CASCADE');
    await kit.ds.query('ALTER TABLE users ENABLE TRIGGER trg_users_account_tree_immutable');
  });

  it('start with a valid token stores only its hash; verify creates the sub-account in one transaction and uses the token', async () => {
    const owner = await mkOwner();
    const { token } = (await invites.createInvite(owner as never)).data;
    await auth.startRegistration('kid@x.io', 'Password1', 'Kid', undefined, 'VN', token);
    const stored = pendingKeys().map((k) => redis.store.get(k)).join('|');
    expect(stored).not.toContain(token);
    expect(stored).toContain('inviteTokenHash');
    const res = await verify('kid@x.io');
    expect(res.message).toBe('Registration successful');
    const [kid] = await kit.ds.query(
      `SELECT parent_account_id, root_account_id, referrer_id, region_code, full_name, roles, password_hash FROM users WHERE email = 'kid@x.io'`,
    );
    expect(kid).toMatchObject({ parent_account_id: owner.id, root_account_id: owner.id, referrer_id: owner.id, region_code: 'VN', full_name: 'Kid', roles: 'BUYER', password_hash: 'h:Password1' });
    expect(await counter(owner.id)).toBe(1);
    expect((await kit.ds.query('SELECT status FROM sub_account_invites'))[0].status).toBe('USED');
    expect(await kit.ds.query('SELECT 1 FROM wallets')).toHaveLength(1);
    expect(notify.toUser).toHaveBeenCalledWith(owner.id, expect.any(String), expect.any(String), expect.anything(), expect.anything());
    expect(pendingKeys()).toHaveLength(0); // the pending record is cleared
    expect(consistencyViolations(await checkSubAccountConsistency(kit.ds))).toEqual([]);
  });

  it('a token cannot be mixed with a referral code, and a bad token stores nothing and sends no mail', async () => {
    const owner = await mkOwner();
    const { token } = (await invites.createInvite(owner as never)).data;
    await expect(auth.startRegistration('a@x.io', 'Password1', 'A', 'REFCODE1', undefined, token)).rejects.toMatchObject({ code: ErrorCode.REFERRER_INVALID });
    await expect(auth.startRegistration('a@x.io', 'Password1', 'A', undefined, undefined, 'no-such-token')).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_INVITE_INVALID });
    expect(pendingKeys()).toHaveLength(0);
    expect(mail.send).not.toHaveBeenCalled();
  });

  it('two people start with the same token: the first to verify wins, the second gets SUB_ACCOUNT_INVITE_INVALID and no account', async () => {
    const owner = await mkOwner();
    const { token } = (await invites.createInvite(owner as never)).data;
    await auth.startRegistration('one@x.io', 'Password1', 'One', undefined, undefined, token);
    await auth.startRegistration('two@x.io', 'Password1', 'Two', undefined, undefined, token);
    const res = await Promise.allSettled([verify('one@x.io'), verify('two@x.io')]);
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((res.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: ErrorCode.SUB_ACCOUNT_INVITE_INVALID });
    expect(await counter(owner.id)).toBe(1);
    expect(await kit.ds.query(`SELECT 1 FROM users WHERE email IN ('one@x.io','two@x.io')`)).toHaveLength(1);
  });

  it('a full owner (cap) refuses at verify with 409, the token stays usable and the pending registration is kept', async () => {
    await kit.settings.set({ id: randomUUID() } as never, 'maxSubAccountsPerAccount', 1, 't');
    const owner = await mkOwner();
    await kit.core.createUnder(owner.id, { email: 'first@x.io', passwordHash: 'h' }, 'OWNER', { id: owner.id });
    const { token } = (await invites.createInvite(owner as never)).data;
    await auth.startRegistration('late@x.io', 'Password1', 'Late', undefined, undefined, token);
    await expect(verify('late@x.io')).rejects.toMatchObject({ code: ErrorCode.SUB_ACCOUNT_LIMIT });
    expect((await kit.ds.query('SELECT status FROM sub_account_invites'))[0].status).toBe('PENDING');
    expect(pendingKeys()).toHaveLength(1);
    await kit.settings.set({ id: randomUUID() } as never, 'maxSubAccountsPerAccount', 2, 't');
    await verify('late@x.io');
    expect(await counter(owner.id)).toBe(2);
  });

  it('resend and a capped re-submit keep the invite; a re-submit WITHOUT a token makes it a normal registration', async () => {
    const owner = await mkOwner();
    const { token } = (await invites.createInvite(owner as never)).data;
    await auth.startRegistration('r@x.io', 'Password1', 'R', undefined, undefined, token);
    await auth.resendRegistrationOtp('r@x.io');
    jest.spyOn(otp, 'allowCodeRequest').mockResolvedValueOnce({ allowed: false, firstThrottle: false } as never);
    await auth.startRegistration('r@x.io', 'Password2', 'R2', undefined, undefined, token);
    const key = pendingKeys().find((k) => k.includes('r@x.io'))!;
    expect(JSON.parse(redis.store.get(key)!).inviteTokenHash).toBeTruthy();
    // a fresh start without the token: no invite in the record, a normal account at verify
    await auth.startRegistration('r@x.io', 'Password3', 'R3');
    expect(JSON.parse(redis.store.get(key)!).inviteTokenHash).toBeUndefined();
  });

  it('C02: a resent code keeps the invite: verifying with the SECOND code still creates the sub-account', async () => {
    const owner = await mkOwner();
    const { token } = (await invites.createInvite(owner as never)).data;
    await auth.startRegistration('resent@x.io', 'Password1', 'Resent', undefined, undefined, token);
    await auth.resendRegistrationOtp('resent@x.io');
    await verify('resent@x.io');
    const [kid] = await kit.ds.query(`SELECT parent_account_id, status FROM users WHERE email = 'resent@x.io'`);
    expect(kid).toEqual({ parent_account_id: owner.id, status: 'ACTIVE' });
    expect((await kit.ds.query('SELECT status FROM sub_account_invites'))[0].status).toBe('USED');
  });

  it('a registration without a token is untouched by C4: no invite field, no sub-account columns set', async () => {
    await auth.startRegistration('plain@x.io', 'Password1', 'Plain');
    const key = pendingKeys()[0];
    expect(Object.keys(JSON.parse(redis.store.get(key)!)).sort()).toEqual(['fullName', 'otpHash', 'passwordHash', 'referrerCode', 'regionCode']);
    await verify('plain@x.io');
    const [u] = await kit.ds.query(`SELECT parent_account_id, root_account_id, sub_account_count FROM users WHERE email = 'plain@x.io'`);
    expect(u.parent_account_id).toBeNull();
    expect(u.sub_account_count).toBe(0);
  });
});
