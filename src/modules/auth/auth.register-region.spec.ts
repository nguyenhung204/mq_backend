import { RegionInvalidException } from '../../common/errors/domain.exceptions';
import { fakeRedis } from '../../common/testing/fake-redis';
import { AttemptLimiterService } from '../../infra/redis/attempt-limiter.service';
import { AuthService } from './auth.service';
import { OtpService } from './otp.service';

/** C3a: the region chosen at registration travels through the Redis pending record to the created user. */
function build(enabled: string[] = ['TW', 'VN', 'MY', 'SG']) {
  const redis: any = fakeRedis();
  const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const limiter = new AttemptLimiterService(redis, audit as never);
  const password: any = {
    hash: async (v: string) => `h:${v}`,
    verify: async (h: string, v: string) => h === `h:${v}`,
  };
  const otp = new OtpService(redis, password, { get: () => undefined } as never, audit as never, limiter);
  const code = '123456';
  jest.spyOn(otp, 'generateCode').mockReturnValue(code);
  const users = {
    existsBlockingRegistration: jest.fn(async () => false),
    findByReferralCode: jest.fn(async () => null),
    createBuyer: jest.fn(async (input: { email: string; regionCode?: string }) => ({
      id: 'u1',
      email: input.email,
      status: 'ACTIVE',
      roles: ['BUYER'],
      regionCode: input.regionCode ?? 'TW',
    })),
    toLoginProfile: jest.fn(() => ({})),
  };
  const regions = {
    assertEnabled: jest.fn(async (c: unknown) => {
      const up = typeof c === 'string' ? c.trim().toUpperCase() : '';
      if (!enabled.includes(up)) throw new RegionInvalidException(c);
      return { code: up };
    }),
  };
  const svc = new AuthService(
    users as never,
    { hash: async (v: string) => `h:${v}` } as never,
    otp,
    { issueTokens: jest.fn(async () => ({ accessToken: 'a', refreshToken: 'r' })) } as never,
    { send: jest.fn() } as never,
    { emit: jest.fn() } as never,
    audit as never,
    { ensureWallet: jest.fn() } as never,
    { syncOnRegister: jest.fn() } as never,
    { toUser: jest.fn() } as never,
    regions as never,
    { findPendingByEmail: async () => null } as never,
  );
  const verify = (email = 'new@x.io') => svc.verifyRegistrationOtp(email, code);
  return { svc, otp, users, regions, audit, verify, redis, setEnabled: (e: string[]) => { enabled.length = 0; enabled.push(...e); } };
}

describe('registration with a region (C3a)', () => {
  it('stores the chosen region (any case) and creates the user in it', async () => {
    const t = build();
    await t.svc.startRegistration('new@x.io', 'Password1', 'N', undefined, 'vn');
    await t.verify();
    expect(t.users.createBuyer).toHaveBeenCalledWith(expect.objectContaining({ regionCode: 'VN' }));
  });

  it('no region given: the user is created without one (the column default TW applies)', async () => {
    const t = build();
    await t.svc.startRegistration('new@x.io', 'Password1');
    await t.verify();
    expect(t.regions.assertEnabled).not.toHaveBeenCalled();
    expect(t.users.createBuyer.mock.calls[0][0].regionCode).toBeUndefined();
  });

  it.each(['US', 'us', '', 'XX', 'T'])('region %p is refused with REGION_INVALID and nothing is stored or sent', async (bad) => {
    const t = build();
    await expect(t.svc.startRegistration('new@x.io', 'Password1', undefined, undefined, bad)).rejects.toBeInstanceOf(RegionInvalidException);
    expect(t.redis.store.size).toBe(0);
    expect(t.users.createBuyer).not.toHaveBeenCalled();
  });

  it('a resend keeps the chosen region (the pending record is re-saved)', async () => {
    const t = build();
    await t.svc.startRegistration('new@x.io', 'Password1', 'N', undefined, 'SG');
    await t.svc.resendRegistrationOtp('new@x.io');
    await t.verify();
    expect(t.users.createBuyer).toHaveBeenCalledWith(expect.objectContaining({ regionCode: 'SG' }));
  });

  it('a re-submit swallowed by the request cap still stores the NEW region against the old code', async () => {
    const t = build();
    await t.svc.startRegistration('new@x.io', 'Password1', 'N', undefined, 'MY');
    jest.spyOn(t.otp, 'allowCodeRequest').mockResolvedValue({ allowed: false, firstThrottle: false } as never);
    await t.svc.startRegistration('new@x.io', 'Password2', 'N', undefined, 'VN');
    await t.verify();
    expect(t.users.createBuyer).toHaveBeenCalledWith(expect.objectContaining({ regionCode: 'VN' }));
  });

  it('a capped re-submit WITHOUT a region resets the pending region to the default (same as a fresh registration)', async () => {
    const t = build();
    await t.svc.startRegistration('new@x.io', 'Password1', 'N', undefined, 'MY');
    jest.spyOn(t.otp, 'allowCodeRequest').mockResolvedValue({ allowed: false, firstThrottle: false } as never);
    await t.svc.startRegistration('new@x.io', 'Password2', 'N');
    await t.verify();
    expect(t.users.createBuyer.mock.calls[0][0].regionCode).toBeUndefined();
  });

  it('a region switched off between start and verify is refused at verify, no user is created', async () => {
    const t = build();
    await t.svc.startRegistration('new@x.io', 'Password1', 'N', undefined, 'VN');
    t.setEnabled(['TW']);
    await expect(t.verify()).rejects.toBeInstanceOf(RegionInvalidException);
    expect(t.users.createBuyer).not.toHaveBeenCalled();
  });

  it('a pending record written before C3a (no regionCode field) still verifies and gets the default', async () => {
    const t = build();
    await t.svc.startRegistration('new@x.io', 'Password1');
    const key = [...t.redis.store.keys()].find((k) => k.includes('new@x.io'))!;
    const rec = JSON.parse(t.redis.store.get(key)!);
    delete rec.regionCode;
    t.redis.store.set(key, JSON.stringify(rec));
    await t.verify();
    expect(t.users.createBuyer.mock.calls[0][0].regionCode).toBeUndefined();
  });
});
