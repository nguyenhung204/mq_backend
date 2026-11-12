import { TooManyRequestsException } from '../../common/errors/domain.exceptions';
import {
  AttemptLimiterService,
  ATTEMPT_LOCK_SECONDS,
} from './attempt-limiter.service';

/** Minimal in-memory Redis (get/set/del/expire/incr) that tracks TTLs. */
function fakeRedis() {
  const store = new Map<string, string>();
  const ttl = new Map<string, number>();
  return {
    store,
    ttl,
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string, t: number) => {
      store.set(k, v);
      ttl.set(k, t);
    },
    del: async (...ks: string[]) => ks.forEach((k) => store.delete(k)),
    expire: async (k: string, t: number) => {
      ttl.set(k, t);
    },
    raw: {
      incr: async (k: string) => {
        const n = Number(store.get(k) ?? 0) + 1;
        store.set(k, String(n));
        return n;
      },
    },
  };
}

describe('AttemptLimiterService (N4)', () => {
  const setup = () => {
    const redis = fakeRedis();
    const audit = { warn: jest.fn() };
    const svc = new AttemptLimiterService(redis as never, audit as never);
    return { redis, audit, svc };
  };
  const fail = async (svc: AttemptLimiterService, scope: any, id: string) => {
    const n = await svc.begin(scope, id);
    await svc.finish(scope, id, false, n, { actorId: id });
  };

  it('4 failures do not lock; the 5th failure locks for 15 minutes', async () => {
    const { svc, redis } = setup();
    for (let i = 0; i < 4; i++) await fail(svc, 'wallet-pin', 'u1');
    await expect(svc.begin('wallet-pin', 'u1')).resolves.toBe(5);
    await svc.finish('wallet-pin', 'u1', false, 5);
    expect(redis.ttl.get('attempts:lock:wallet-pin:u1')).toBe(ATTEMPT_LOCK_SECONDS);
    await expect(svc.begin('wallet-pin', 'u1')).rejects.toBeInstanceOf(
      TooManyRequestsException,
    );
  });

  it('a locked user is rejected even with the correct secret (begin throws before verification)', async () => {
    const { svc } = setup();
    for (let i = 0; i < 5; i++) await fail(svc, 'wallet-pin', 'u1');
    const verify = jest.fn();
    await expect(
      (async () => {
        await svc.begin('wallet-pin', 'u1');
        verify();
      })(),
    ).rejects.toBeInstanceOf(TooManyRequestsException);
    expect(verify).not.toHaveBeenCalled();
  });

  it('success resets the counter', async () => {
    const { svc } = setup();
    for (let i = 0; i < 4; i++) await fail(svc, 'wallet-pin', 'u1');
    const n = await svc.begin('wallet-pin', 'u1');
    await svc.finish('wallet-pin', 'u1', true, n);
    for (let i = 0; i < 4; i++) await fail(svc, 'wallet-pin', 'u1');
    await expect(svc.begin('wallet-pin', 'u1')).resolves.toBe(5);
  });

  it('counters are per scope and per subject', async () => {
    const { svc } = setup();
    for (let i = 0; i < 5; i++) await fail(svc, 'wallet-pin', 'u1');
    await expect(svc.begin('wallet-pin-otp', 'u1')).resolves.toBe(1);
    await expect(svc.begin('wallet-pin', 'u2')).resolves.toBe(1);
  });

  it('parallel guesses cannot exceed the limit by racing (slot reserved before verify)', async () => {
    const { svc } = setup();
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => svc.begin('password-reset-otp', 'a@b.c')),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
  });

  it('every failure is audited (persisted prefix), the locking one flagged', async () => {
    const { svc, audit } = setup();
    for (let i = 0; i < 5; i++) await fail(svc, 'wallet-pin', 'u1');
    expect(audit.warn).toHaveBeenCalledTimes(5);
    expect(audit.warn.mock.calls[0][0]).toMatchObject({
      action: 'wallet.pin.verify_failed',
      outcome: 'failure',
      reason: 'invalid',
    });
    expect(audit.warn.mock.calls[4][0]).toMatchObject({ reason: 'locked' });
  });

  it('password-reset audit keeps the email out of varchar(64) resource_id', async () => {
    const { svc, audit } = setup();
    const longEmail = `${'x'.repeat(70)}@example.com`;
    const n = await svc.begin('password-reset-otp', longEmail);
    await svc.finish('password-reset-otp', longEmail, false, n);
    const call = audit.warn.mock.calls[0][0];
    expect(call.resourceId).toBeUndefined();
    expect(call.meta.email).toBe(longEmail);
  });
});
