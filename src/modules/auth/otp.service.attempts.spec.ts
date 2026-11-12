import { InvalidOtpException, TooManyRequestsException } from '../../common/errors/domain.exceptions';
import { AttemptLimiterService } from '../../infra/redis/attempt-limiter.service';
import { OtpService } from './otp.service';

function build() {
  const store = new Map<string, string>();
  const redis: any = {
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string) => void store.set(k, v),
    del: async (...k: string[]) => k.forEach((x) => store.delete(x)),
    expire: async () => undefined,
    getJson: async (k: string) => (store.has(k) ? JSON.parse(store.get(k)!) : null),
    setJson: async (k: string, v: unknown) => void store.set(k, JSON.stringify(v)),
    raw: { incr: async (k: string) => {
      const n = Number(store.get(k) ?? 0) + 1;
      store.set(k, String(n));
      return n;
    } },
  };
  const audit = { warn: jest.fn() };
  const limiter = new AttemptLimiterService(redis, audit as never);
  const password: any = {
    hash: async (v: string) => `h:${v}`,
    verify: jest.fn(async (h: string, v: string) => h === `h:${v}`),
  };
  const config: any = { get: () => undefined };
  const svc = new OtpService(redis, password, config, { warn: jest.fn() } as never, limiter);
  return { svc, password, audit };
}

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
