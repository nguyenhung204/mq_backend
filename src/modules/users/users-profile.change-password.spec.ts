import {
  IncorrectPasswordException,
  TooManyRequestsException,
} from '../../common/errors/domain.exceptions';
import { fakeRedis } from '../../common/testing/fake-redis';
import { AttemptLimiterService } from '../../infra/redis/attempt-limiter.service';
import { UsersProfileService } from './users-profile.service';

describe('M-6: changePassword attempt counter', () => {
  const build = () => {
    const limiter = new AttemptLimiterService(
      fakeRedis() as never,
      { warn: jest.fn() } as never,
    );
    const password = {
      verify: jest.fn(async (h: string, v: string) => h === `h:${v}`),
      hash: jest.fn(async (v: string) => `h:${v}`),
    };
    const usersService = {
      findByIdOrFail: jest.fn(async () => ({ id: 'u1', passwordHash: 'h:right' })),
      updatePasswordHash: jest.fn(),
    };
    const tokens = { revokeAllUserRefreshTokens: jest.fn() };
    const svc = new UsersProfileService(
      usersService as never,
      password as never,
      {} as never,
      tokens as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { info: jest.fn() } as never,
      limiter,
      {} as never,
    );
    return { svc, password, usersService };
  };

  it('5 wrong current passwords lock; the correct one is then refused without hashing', async () => {
    const { svc, password, usersService } = build();
    for (let i = 0; i < 5; i++)
      await expect(svc.changePassword('u1', 'wrong', 'newpass1')).rejects.toBeInstanceOf(
        IncorrectPasswordException,
      );
    password.verify.mockClear();
    await expect(svc.changePassword('u1', 'right', 'newpass1')).rejects.toBeInstanceOf(
      TooManyRequestsException,
    );
    expect(password.verify).not.toHaveBeenCalled();
    expect(usersService.updatePasswordHash).not.toHaveBeenCalled();
  });

  it('success within the budget changes the password and resets the counter', async () => {
    const { svc, usersService } = build();
    for (let i = 0; i < 4; i++)
      await svc.changePassword('u1', 'wrong', 'newpass1').catch(() => undefined);
    await svc.changePassword('u1', 'right', 'newpass1');
    expect(usersService.updatePasswordHash).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 4; i++)
      await svc.changePassword('u1', 'wrong', 'newpass1').catch(() => undefined);
    await svc.changePassword('u1', 'right', 'newpass1');
    expect(usersService.updatePasswordHash).toHaveBeenCalledTimes(2);
  });
});
