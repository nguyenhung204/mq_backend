import Redis from 'ioredis';
import { RedisService } from '../../infra/redis/redis.service';
import { AttemptLimiterService } from '../../infra/redis/attempt-limiter.service';
import { AuthService } from './auth.service';
import { OtpService } from './otp.service';


/**
 * Pre-existing auth bug (found by the C4 security review round 2, verified on a REAL Redis): when the per-email request cap
 * swallowed a registration start, `startRegistration` still REWROTE the pending record of the registration whose code had
 * already been mailed. Whoever re-submitted for an address (the cap is per e-mail, so an attacker can exhaust it first)
 * replaced the password hash and referral code that the mailbox holder's code would then create the account with.
 * Gated on TEST_REDIS_URL.
 */
const URL = process.env.TEST_REDIS_URL;
(URL ? describe : describe.skip)('registration start over the request cap does not touch the pending record (real Redis)', () => {
  let raw: Redis;
  let redis: RedisService;
  let auth: AuthService;
  let otp: OtpService;
  const email = `cap-${process.pid}-${Math.random().toString(36).slice(2, 8)}@x.io`;
  const hashOf = (p: string) => `h:${p}`;
  const mailed: string[] = [];
  let createBuyer: jest.Mock;

  beforeAll(() => {
    raw = new Redis(URL as string);
    redis = new RedisService({ getOrThrow: () => URL } as never);
    const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const password: any = { hash: async (v: string) => hashOf(v), verify: async (h: string, v: string) => h === hashOf(v) };
    otp = new OtpService(redis, password, { get: () => undefined } as never, audit as never, new AttemptLimiterService(redis, audit as never));
    jest.spyOn(otp, 'generateCode').mockImplementation(() => String(100000 + mailed.length));
    const users = {
      existsBlockingRegistration: async () => false,
      findByReferralCode: async (c: string) => (c.endsWith('REF') ? { id: `ref-${c}`, status: 'ACTIVE' } : null),
      createBuyer: jest.fn(async (i: { email: string; passwordHash: string; referrerId: string | null }) => ({ id: 'u1', ...i, status: 'ACTIVE' })),
      toLoginProfile: () => ({}),
    };
    auth = new AuthService(
      users as never, password, otp, { issueTokens: jest.fn(async () => ({})) } as never,
      { send: jest.fn(async (m: { variables: { code: string } }) => void mailed.push(m.variables.code)) } as never,
      { emit: jest.fn() } as never, audit as never, { ensureWallet: jest.fn() } as never, { syncOnRegister: jest.fn() } as never,
      { toUser: jest.fn() } as never, { assertEnabled: jest.fn() } as never, { findPendingByEmail: async () => null } as never,
    );
    createBuyer = users.createBuyer;
  });
  beforeEach(() => {
    mailed.length = 0;
    createBuyer.mockClear();
    jest.spyOn(otp, 'generateCode').mockImplementation(() => String(100000 + mailed.length));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    const keys = await raw.keys(`*${email}*`);
    if (keys.length) await raw.del(...keys);
    await raw.quit();
    await redis.onModuleDestroy();
  });

  it('the cap refusal leaves the referral code of the in-flight registration as it was, and no passwordHash is ever stored in Redis', async () => {
    await auth.startRegistration(email, 'Victim', 'VICTIMREF');
    const victimCode = mailed[mailed.length - 1];
    const key = (await raw.keys(`otp:register:${email}`))[0];
    const before = JSON.parse((await raw.get(key))!);
    expect(before.passwordHash).toBeUndefined();
    expect(before.referrerCode).toBe('VICTIMREF');
    // the e-mail's request budget is used up (the attacker exhausts his own bucket first; here: the counters are filled)
    const capSpy = jest.spyOn(otp, 'allowCodeRequest').mockResolvedValue({ allowed: false, firstThrottle: false });
    const answer = await auth.startRegistration(email, 'Attacker', 'ATTACKERREF');
    expect(answer.message).toBe('OTP has been sent to your email'); // same generic answer, nothing leaks
    const after = JSON.parse((await raw.get(key))!);
    expect(after).toEqual(before); // the pending record is untouched
    // the mailbox holder's code creates the account with the password chosen at verifyRegistrationOtp and the original referrer
    capSpy.mockRestore();
    const session = await auth.verifyRegistrationOtp(email, victimCode, 'Victim-pw-1');
    expect(session.message).toBe('Registration successful');
    const created = createBuyer.mock.calls[0][0];
    expect(created.passwordHash).toBe(hashOf('Victim-pw-1'));
    expect(created.referrerId).toBe('ref-VICTIMREF');
  });

  it('an attacker calling startRegistration BEFORE the cap cannot set or overwrite any password for the victim', async () => {
    const victimEmail = `precap-${process.pid}-${Math.random().toString(36).slice(2, 8)}@x.io`;
    try {
      // Attacker initiates registration for victim's email before cap is hit
      await auth.startRegistration(victimEmail, 'Attacker');
      const key = (await raw.keys(`otp:register:${victimEmail}`))[0];
      const pending = JSON.parse((await raw.get(key))!);
      expect(pending.passwordHash).toBeUndefined();

      // Victim receives the mailed OTP and completes registration with their own password
      const lastCode = mailed[mailed.length - 1];
      const session = await auth.verifyRegistrationOtp(victimEmail, lastCode, 'Victim-chosen-pw');
      expect(session.message).toBe('Registration successful');
      const lastCreated = createBuyer.mock.calls[createBuyer.mock.calls.length - 1][0];
      expect(lastCreated.email).toBe(victimEmail);
      expect(lastCreated.passwordHash).toBe(hashOf('Victim-chosen-pw'));
    } finally {
      const keys = await raw.keys(`*${victimEmail}*`);
      if (keys.length) await raw.del(...keys);
    }
  });
});
