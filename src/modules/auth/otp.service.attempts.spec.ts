import { InvalidOtpException, RegistrationNotFoundException, TooManyRequestsException } from '../../common/errors/domain.exceptions';
import { AttemptLimiterService } from '../../infra/redis/attempt-limiter.service';
import { fakeRedis } from '../../common/testing/fake-redis';
import { requestContext } from '../../common/request-context';
import {
  OTP_BURN_AFTER,
  OTP_REQUEST_MAX_PER_EMAIL_PER_WINDOW,
  OTP_REQUEST_MAX_PER_WINDOW,
  OtpService,
} from './otp.service';

function build() {
  const redis: any = fakeRedis();
  const audit = { warn: jest.fn() };
  const limiter = new AttemptLimiterService(redis, audit as never);
  const password: any = {
    hash: async (v: string) => `h:${v}`,
    verify: jest.fn(async (h: string, v: string) => h === `h:${v}`),
  };
  const config: any = { get: () => undefined };
  const svc = new OtpService(redis, password, config, { warn: jest.fn() } as never, limiter);
  return { svc, password, audit, redis };
}

const fromIp = <T>(ip: string, fn: () => Promise<T>) =>
  requestContext.run({ actorIp: ip, actorId: null, actorEmail: null }, fn);

describe.each([
  ['wallet PIN OTP', 'wallet-pin-otp'],
  ['password reset OTP', 'password-reset-otp'],
])('%s attempt counter (N4)', (_n, scope) => {
  const save = (svc: OtpService) =>
    scope === 'wallet-pin-otp'
      ? svc.saveWalletPinOtp('u1', '123456')
      : svc.savePasswordResetOtp('a@b.c', '123456');
  const verify = (svc: OtpService, code: string) =>
    scope === 'wallet-pin-otp'
      ? svc.verifyWalletPinOtp('u1', code)
      : svc.verifyPasswordResetOtp('A@b.c', code);

  it('5 wrong codes lock; the correct code is then refused without hashing; before that it works', async () => {
    const { svc, password } = build();
    await save(svc);
    for (let i = 0; i < 5; i++)
      await expect(verify(svc, '000000')).rejects.toBeInstanceOf(InvalidOtpException);
    password.verify.mockClear();
    await expect(verify(svc, '123456')).rejects.toBeInstanceOf(TooManyRequestsException);
    expect(password.verify).not.toHaveBeenCalled();
  });

  it('a correct code after 4 failures succeeds and resets the counter', async () => {
    const { svc } = build();
    await save(svc);
    for (let i = 0; i < 4; i++)
      await expect(verify(svc, '000000')).rejects.toBeInstanceOf(InvalidOtpException);
    await expect(verify(svc, '123456')).resolves.toBeUndefined();
    for (let i = 0; i < 4; i++)
      await expect(verify(svc, '000000')).rejects.toBeInstanceOf(InvalidOtpException);
  });
});

describe('SEC-P2-02: unauthenticated OTP flows cannot be used to lock the real owner out', () => {
  const resetVerify = (svc: OtpService, code: string, ip: string) =>
    fromIp(ip, () => svc.verifyPasswordResetOtp('victim@x.io', code));

  it('an attacker locking their own (email, IP) does not block the owner on another IP', async () => {
    const { svc } = build();
    await svc.savePasswordResetOtp('victim@x.io', '123456');
    for (let i = 0; i < 5; i++)
      await expect(resetVerify(svc, '000000', '6.6.6.6')).rejects.toBeInstanceOf(InvalidOtpException);
    await expect(resetVerify(svc, '000000', '6.6.6.6')).rejects.toBeInstanceOf(TooManyRequestsException);
    await expect(resetVerify(svc, '123456', '1.1.1.1')).resolves.toBeUndefined();
  });

  it('the owner on the attacker IP is locked only on that IP (same bucket), not globally', async () => {
    const { svc } = build();
    await svc.savePasswordResetOtp('victim@x.io', '123456');
    for (let i = 0; i < 5; i++)
      await resetVerify(svc, '000000', '6.6.6.6').catch(() => undefined);
    await expect(resetVerify(svc, '123456', '6.6.6.6')).rejects.toBeInstanceOf(TooManyRequestsException);
    await expect(resetVerify(svc, '123456', '2.2.2.2')).resolves.toBeUndefined();
  });

  it('many IPs cannot brute-force one code: it is burned after OTP_BURN_AFTER wrong attempts', async () => {
    const { svc, password, redis } = build();
    await svc.savePasswordResetOtp('victim@x.io', '123456');
    for (let i = 0; i < OTP_BURN_AFTER; i++)
      await expect(resetVerify(svc, '000000', `9.9.9.${i}`)).rejects.toBeInstanceOf(InvalidOtpException);
    expect(redis.store.has('reset:otp:victim@x.io') || [...redis.store.keys()].some((k) => k.includes('victim@x.io') && !k.startsWith('attempts:'))).toBe(false);
    password.verify.mockClear();
    // even the correct code no longer works: a new code must be requested
    await expect(resetVerify(svc, '123456', '1.1.1.1')).rejects.toBeInstanceOf(InvalidOtpException);
    expect(password.verify).not.toHaveBeenCalled();
    // a new code works and gets a fresh budget
    await svc.savePasswordResetOtp('victim@x.io', '654321');
    await expect(resetVerify(svc, '654321', '1.1.1.1')).resolves.toBeUndefined();
  });

  it('registration OTP: same per-(email, IP) lock and burn', async () => {
    const { svc } = build();
    await svc.saveRegistrationOtp('new@x.io', 'hash', '123456');
    const v = (code: string, ip: string) => fromIp(ip, () => svc.verifyRegistrationOtp('new@x.io', code));
    for (let i = 0; i < 5; i++) await v('000000', '6.6.6.6').catch(() => undefined);
    await expect(v('123456', '6.6.6.6')).rejects.toBeInstanceOf(TooManyRequestsException);
    await expect(v('123456', '1.1.1.1')).resolves.toMatchObject({ passwordHash: 'hash' });
  });
});

describe('M-6: email-change OTP counter', () => {
  it('5 wrong codes lock the session user; a correct code after 4 failures works', async () => {
    const { svc } = build();
    await svc.saveEmailChangeOtp('u1', 'n@x.io', '123456');
    for (let i = 0; i < 4; i++)
      await expect(svc.verifyEmailChangeOtp('u1', 'n@x.io', '000000')).rejects.toBeInstanceOf(InvalidOtpException);
    await expect(svc.verifyEmailChangeOtp('u1', 'n@x.io', '123456')).resolves.toBe('n@x.io');
    for (let i = 0; i < 5; i++)
      await svc.verifyEmailChangeOtp('u1', 'n@x.io', '000000').catch(() => undefined);
    await expect(svc.verifyEmailChangeOtp('u1', 'n@x.io', '123456')).rejects.toBeInstanceOf(TooManyRequestsException);
  });
});

describe('OTP burn counter lifecycle (N14, N15, N20, N48, N21)', () => {
  const resetV = (svc: OtpService, code: string, ip = '1.1.1.1') =>
    fromIp(ip, () => svc.verifyPasswordResetOtp('o@x.io', code));
  const burnWith = async (svc: OtpService, verify: (ip: string) => Promise<unknown>) => {
    for (let i = 0; i < OTP_BURN_AFTER; i++) await verify(`9.9.9.${i}`).catch(() => undefined);
  };

  it('a fresh password-reset code starts a fresh burn budget; one wrong guess does not burn it', async () => {
    const { svc, redis } = build();
    await svc.savePasswordResetOtp('o@x.io', '111111');
    await burnWith(svc, (ip) => resetV(svc, '000000', ip));
    expect(redis.store.get('attempts:count:otp-burn:password-reset:o@x.io')).toBe(String(OTP_BURN_AFTER));
    await svc.savePasswordResetOtp('o@x.io', '222222');
    expect(redis.store.has('attempts:count:otp-burn:password-reset:o@x.io')).toBe(false);
    await expect(resetV(svc, '000000', '3.3.3.3')).rejects.toBeInstanceOf(InvalidOtpException);
    // still alive after one wrong guess on the new code
    await expect(resetV(svc, '222222', '4.4.4.4')).resolves.toBeUndefined();
  });

  it('a fresh registration code starts a fresh burn budget', async () => {
    const { svc, redis } = build();
    await svc.saveRegistrationOtp('o@x.io', 'h', '111111');
    await burnWith(svc, (ip) => fromIp(ip, () => svc.verifyRegistrationOtp('o@x.io', '000000')));
    await svc.saveRegistrationOtp('o@x.io', 'h', '222222');
    expect(redis.store.has('attempts:count:otp-burn:registration:o@x.io')).toBe(false);
    await expect(fromIp('3.3.3.3', () => svc.verifyRegistrationOtp('o@x.io', '000000'))).rejects.toBeInstanceOf(InvalidOtpException);
    await expect(fromIp('4.4.4.4', () => svc.verifyRegistrationOtp('o@x.io', '222222'))).resolves.toMatchObject({ passwordHash: 'h' });
  });

  it('a successful verify clears the burn counter; a wrong guess does not', async () => {
    const { svc, redis } = build();
    const key = 'attempts:count:otp-burn:password-reset:o@x.io';
    await svc.savePasswordResetOtp('o@x.io', '111111');
    for (let i = 0; i < 3; i++) await resetV(svc, '000000', `5.5.5.${i}`).catch(() => undefined);
    expect(redis.store.get(key)).toBe('3');
    await resetV(svc, '111111', '6.6.6.6');
    expect(redis.store.has(key)).toBe(false);
  });

  it('N21: 10 wrong registration attempts across IPs delete the pending registration', async () => {
    const { svc } = build();
    await svc.saveRegistrationOtp('o@x.io', 'h', '111111');
    await burnWith(svc, (ip) => fromIp(ip, () => svc.verifyRegistrationOtp('o@x.io', '000000')));
    await expect(svc.getPendingRegistration('o@x.io')).rejects.toBeInstanceOf(RegistrationNotFoundException);
  });

  it('N2: a parallel burst verifies at most OTP_BURN_AFTER guesses', async () => {
    const { svc, password } = build();
    await svc.savePasswordResetOtp('o@x.io', '111111');
    password.verify.mockClear();
    await Promise.allSettled(
      Array.from({ length: 40 }, (_v, i) => resetV(svc, '000000', `7.7.${i % 8}.${Math.floor(i / 8)}`)),
    );
    expect(password.verify.mock.calls.length).toBeLessThanOrEqual(OTP_BURN_AFTER);
  });
});

describe('email normalisation, audit resource id, IPv6 bucket (N23, N24, e)', () => {
  it('N23: Vic@X.com and vic@x.com share one counter and lock', async () => {
    const { svc } = build();
    await svc.savePasswordResetOtp('Vic@X.com', '123456');
    for (let i = 0; i < 3; i++)
      await fromIp('1.1.1.1', () => svc.verifyPasswordResetOtp('Vic@X.com', '0')).catch(() => undefined);
    for (let i = 0; i < 2; i++)
      await fromIp('1.1.1.1', () => svc.verifyPasswordResetOtp('vic@x.com', '0')).catch(() => undefined);
    await expect(
      fromIp('1.1.1.1', () => svc.verifyPasswordResetOtp('VIC@x.com', '123456')),
    ).rejects.toBeInstanceOf(TooManyRequestsException);
  });

  it('N24: registration-otp failure audit keeps the email out of resource_id', async () => {
    const { svc, audit } = build();
    const email = `${'x'.repeat(50)}@example.com`;
    await svc.saveRegistrationOtp(email, 'h', '123456');
    await fromIp('1.1.1.1', () => svc.verifyRegistrationOtp(email, '000000')).catch(() => undefined);
    const call = audit.warn.mock.calls[0][0];
    expect(call.action).toBe('user.registration_otp.verify_failed');
    // N23: the audited email is the lower-cased one even for mixed-case input
    await svc.saveRegistrationOtp('Mixed@Case.IO', 'h', '123456');
    audit.warn.mockClear();
    await fromIp('1.1.1.1', () => svc.verifyRegistrationOtp('Mixed@Case.IO', '000000')).catch(() => undefined);
    expect(audit.warn.mock.calls[0][0].meta.email).toBe('mixed@case.io');
    expect(call.resourceId).toBeUndefined();
    expect(call.meta.email).toBe(email.toLowerCase());
  });

  it('(e) two addresses in one IPv6 /64 share the lock; another /64 does not', async () => {
    const { svc } = build();
    await svc.savePasswordResetOtp('o@x.io', '123456');
    const v = (code: string, ip: string) => fromIp(ip, () => svc.verifyPasswordResetOtp('o@x.io', code));
    for (let i = 0; i < 5; i++)
      await v('0', `2001:db8:1:2::${i + 1}`).catch(() => undefined);
    await expect(v('123456', '2001:db8:1:2:ffff:eeee:dddd:cccc')).rejects.toBeInstanceOf(TooManyRequestsException);
    await expect(v('123456', '2001:db8:1:3::1')).resolves.toBeUndefined();
  });
});

describe('code request cap: per (email, IP bucket) and per email (N3-01, R21, R23)', () => {
  const ask = (svc: OtpService, ip: string, email = 'a@x.io', kind: 'registration' | 'password-reset' = 'password-reset') =>
    fromIp(ip, () => svc.allowCodeRequest(kind, email));

  it('pins the limits', () => {
    expect(OTP_REQUEST_MAX_PER_WINDOW).toBe(5);
    expect(OTP_REQUEST_MAX_PER_EMAIL_PER_WINDOW).toBe(20);
  });

  it('one IP can use only its own 5/hour; the owner on another IP is not starved', async () => {
    const { svc, redis } = build();
    for (let i = 0; i < 5; i++) expect((await ask(svc, '6.6.6.6')).allowed).toBe(true);
    const sixth = await ask(svc, '6.6.6.6');
    expect(sixth).toEqual({ allowed: false, firstThrottle: true });
    expect(await ask(svc, '6.6.6.6')).toEqual({ allowed: false, firstThrottle: false }); // audit dedupe
    expect((await ask(svc, '1.1.1.1')).allowed).toBe(true); // the owner
    expect(redis.ttl.get('attempts:count:otp-request:password-reset:a@x.io|6.6.6.6')).toBe(3600);
  });

  it('many IPs are bounded by the per-email ceiling of 20 per hour', async () => {
    const { svc } = build();
    const results: boolean[] = [];
    for (let i = 0; i < 24; i++) results.push((await ask(svc, `9.9.${i}.1`)).allowed);
    expect(results.filter(Boolean)).toHaveLength(OTP_REQUEST_MAX_PER_EMAIL_PER_WINDOW);
  });

  it('IPv6 addresses of one /64 share the per-IP budget', async () => {
    const { svc } = build();
    for (let i = 0; i < 5; i++) await ask(svc, `2001:db8:1:2::${i + 1}`);
    expect((await ask(svc, '2001:db8:1:2::ffff')).allowed).toBe(false);
    expect((await ask(svc, '2001:db8:1:3::1')).allowed).toBe(true);
  });

  it('kinds and emails are independent; the email is case-insensitive', async () => {
    const { svc } = build();
    for (let i = 0; i < 3; i++) await ask(svc, '1.1.1.1', 'A@X.io');
    for (let i = 0; i < 2; i++) await ask(svc, '1.1.1.1', 'a@x.io');
    expect((await ask(svc, '1.1.1.1', 'a@X.IO')).allowed).toBe(false); // 6th
    expect((await ask(svc, '1.1.1.1', 'a@x.io', 'registration')).allowed).toBe(true);
    expect((await ask(svc, '1.1.1.1', 'b@x.io')).allowed).toBe(true);
  });

  it('N8: updatePendingRegistrationData keeps the emailed code and its expiry, replaces the data', async () => {
    const { svc, redis } = build();
    await svc.saveRegistrationOtp('o@x.io', 'old-hash', '123456', 'Old', 'REF1');
    const key = [...redis.store.keys()].find((k) => k.includes('o@x.io') && !k.startsWith('attempts:'))!;
    redis.ttl.set(key, 42);
    await svc.updatePendingRegistrationData('o@x.io', 'new-hash', ' New ', 'ref2');
    const stored = JSON.parse(redis.store.get(key)!);
    expect(stored).toMatchObject({ passwordHash: 'new-hash', fullName: 'New', referrerCode: 'REF2', otpHash: 'h:123456' });
    expect(redis.ttl.get(key)).toBe(42);
    await expect(fromIp('1.1.1.1', () => svc.verifyRegistrationOtp('o@x.io', '123456'))).resolves.toMatchObject({ passwordHash: 'new-hash' });
  });

  it('N8: with no pending registration nothing is created', async () => {
    const { svc, redis } = build();
    await svc.updatePendingRegistrationData('none@x.io', 'h');
    expect(redis.store.size).toBe(0);
  });
});

describe('burn guard boundaries (R03, R08)', () => {
  it('R03: 9 wrong guesses, then the correct code on the 10th attempt succeeds', async () => {
    const { svc } = build();
    await svc.savePasswordResetOtp('o@x.io', '123456');
    const v = (code: string, i: number) => fromIp(`8.8.${i}.1`, () => svc.verifyPasswordResetOtp('o@x.io', code));
    for (let i = 0; i < OTP_BURN_AFTER - 1; i++) await v('000000', i).catch(() => undefined);
    await expect(v('123456', 99)).resolves.toBeUndefined();
  });

  it('R08: attempts beyond the budget fail as a plain invalid code (not a 429 that reveals the burn)', async () => {
    const { svc } = build();
    await svc.savePasswordResetOtp('o@x.io', '123456');
    const results = await Promise.allSettled(
      Array.from({ length: 14 }, (_v, i) => fromIp(`7.7.${i}.1`, () => svc.verifyPasswordResetOtp('o@x.io', '000000'))),
    );
    expect(results.every((r) => r.status === 'rejected' && r.reason instanceof InvalidOtpException)).toBe(true);
  });
});
