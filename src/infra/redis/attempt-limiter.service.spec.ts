import { TooManyRequestsException } from '../../common/errors/domain.exceptions';
import { fakeRedis } from '../../common/testing/fake-redis';
import {
  AttemptLimiterService,
  ATTEMPT_LOCK_SECONDS,
} from './attempt-limiter.service';

describe('AttemptLimiterService (N4)', () => {
  const setup = (opts?: Parameters<typeof fakeRedis>[0]) => {
    const redis = fakeRedis(opts);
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
    expect(ATTEMPT_LOCK_SECONDS).toBe(900);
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
  it('AL01: the counter always has a TTL of at most the 15 minute window', async () => {
    const { svc, redis } = setup();
    const n = await svc.begin('wallet-pin', 'u1');
    await svc.finish('wallet-pin', 'u1', false, n);
    const ttl = redis.ttl.get('attempts:count:wallet-pin:u1')!;
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(900);
  });

  it('AL08: the lock TTL is 900 seconds (literal, not the exported constant)', async () => {
    const { svc, redis } = setup();
    for (let i = 0; i < 5; i++) await fail(svc, 'wallet-pin', 'u1');
    expect(redis.ttl.get('attempts:lock:wallet-pin:u1')).toBe(900);
  });

  it('AL09: begin alone (slot taken, finish never ran) locks on the 6th slot', async () => {
    const { svc, redis } = setup();
    for (let i = 0; i < 5; i++) await svc.begin('wallet-pin', 'u1');
    await expect(svc.begin('wallet-pin', 'u1')).rejects.toBeInstanceOf(
      TooManyRequestsException,
    );
    expect(redis.store.get('attempts:lock:wallet-pin:u1')).toBe('1');
    expect(redis.ttl.get('attempts:lock:wallet-pin:u1')).toBe(900);
  });

  it('AL10: while the lock exists the user is refused even if the counter expired', async () => {
    const { svc, redis } = setup();
    for (let i = 0; i < 5; i++) await fail(svc, 'wallet-pin', 'u1');
    redis.store.delete('attempts:count:wallet-pin:u1'); // counter TTL elapsed
    redis.ttl.delete('attempts:count:wallet-pin:u1');
    await expect(svc.begin('wallet-pin', 'u1')).rejects.toBeInstanceOf(
      TooManyRequestsException,
    );
  });

  it('M-4: a failure between the counter ops can never leave a TTL-less counter', async () => {
    // Old code: INCR then EXPIRE; EXPIRE failing left "attempts:count" forever.
    const { svc, redis } = setup({ failOn: ['expire', 'set'] });
    await svc.begin('wallet-pin', 'u1').catch(() => undefined);
    for (const [k] of redis.store) {
      if (k.startsWith('attempts:count:')) {
        expect(redis.ttl.get(k)).toBeGreaterThan(0);
      }
    }
  });

  it('M-4: a failing MULTI creates no key at all and the attempt is refused (fail closed)', async () => {
    const { svc, redis } = setup({ failOn: ['exec'] });
    await expect(svc.begin('wallet-pin', 'u1')).rejects.toThrow();
    expect(redis.store.size).toBe(0);
  });

  it('M-4: a legacy TTL-less counter is repaired on the next hit', async () => {
    const { svc, redis } = setup();
    redis.store.set('attempts:count:wallet-pin:u1', '2'); // zombie, no ttl
    await svc.begin('wallet-pin', 'u1');
    expect(redis.ttl.get('attempts:count:wallet-pin:u1')).toBe(900);
  });

  it('N47: a failed INCR inside the MULTI, or an aborted EXEC, fails closed', async () => {
    const mk = (exec: unknown) => {
      const chain: any = { set: () => chain, incr: () => chain, ttl: () => chain, exec: async () => exec };
      return new AttemptLimiterService(
        { raw: { multi: () => chain }, get: async () => null, expire: jest.fn() } as never,
        { warn: jest.fn() } as never,
      );
    };
    await expect(
      mk([[null, 'OK'], [new Error('WRONGTYPE'), null], [null, 900]]).begin('wallet-pin', 'u1'),
    ).rejects.toThrow('attempt counter unavailable');
    await expect(mk(null).begin('wallet-pin', 'u1')).rejects.toThrow('attempt counter unavailable');
    await expect(
      mk([[null, 'OK'], [null, 'NaN'], [null, 900]]).begin('wallet-pin', 'u1'),
    ).rejects.toThrow('attempt counter unavailable');
  });
});
