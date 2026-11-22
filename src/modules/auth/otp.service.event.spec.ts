import 'reflect-metadata';
import { EventEmitterModule, EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { RedisKeys } from '../../common/constants/redis-keys';
import { fakeRedis } from '../../common/testing/fake-redis';
import { AttemptLimiterService } from '../../infra/redis/attempt-limiter.service';
import { OtpService } from './otp.service';

/** C4: the OTP service drops the claim code of a deleted / discarded account through the real @OnEvent wiring, and never leaks a failure. */
describe('OtpService user.deleted listener', () => {
  const build = async (redis: ReturnType<typeof fakeRedis>) => {
    const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() };
    const mod = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        {
          provide: OtpService,
          useFactory: () =>
            new OtpService(
              redis as never,
              { hash: async (v: string) => `h:${v}`, verify: async () => true } as never,
              { get: () => undefined } as never,
              logger as never,
              new AttemptLimiterService(redis as never, audit as never),
            ),
        },
      ],
    }).compile();
    const app = mod.createNestApplication();
    await app.init(); // registers the @OnEvent handlers on the emitter
    return { app, otp: app.get(OtpService), events: app.get(EventEmitter2), logger };
  };

  it('a user.deleted event carrying the e-mail drops the claim code (K07: the decorator wiring itself, not a direct call)', async () => {
    const redis = fakeRedis();
    const { app, otp, events } = await build(redis);
    await otp.savePasswordResetOtp('gone@x.io', '123456', 'user-1');
    await otp.savePasswordResetOtp('stay@x.io', '123456', 'user-2');
    await events.emitAsync('user.deleted', { userId: 'user-1', email: 'gone@x.io' });
    expect(redis.store.has(RedisKeys.passwordResetOtp('gone@x.io'))).toBe(false);
    expect(redis.store.has(RedisKeys.passwordResetOtp('stay@x.io'))).toBe(true);
    await events.emitAsync('user.deleted', { userId: 'user-3' }); // no e-mail: nothing happens, nothing throws
    await app.close();
  });

  it('a Redis failure is logged, never thrown, so a plain (not awaited) emit cannot produce an unhandled rejection', async () => {
    const redis = fakeRedis({ failOn: ['del'] });
    (redis as unknown as { del: () => Promise<void> }).del = async () => {
      throw new Error('redis down');
    };
    const { app, events, logger } = await build(redis);
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    events.emit('user.deleted', { userId: 'u', email: 'x@x.io' }); // fire and forget, like admin delete does
    await new Promise((r) => setTimeout(r, 50));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
    await app.close();
  });
});
