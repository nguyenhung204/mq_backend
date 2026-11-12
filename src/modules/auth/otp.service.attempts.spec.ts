import { InvalidOtpException, TooManyRequestsException } from '../../common/errors/domain.exceptions';
import { AttemptLimiterService } from '../../infra/redis/attempt-limiter.service';
import { fakeRedis } from '../../common/testing/fake-redis';
import { requestContext } from '../../common/request-context';
import { OTP_BURN_AFTER, OtpService } from './otp.service';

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
