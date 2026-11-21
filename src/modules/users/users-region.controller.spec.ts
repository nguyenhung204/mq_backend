import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { IDEMPOTENT_KEY } from '../../common/decorators/idempotent.decorator';
import { PERMISSIONS_KEY } from '../../common/decorators/require-permissions.decorator';
import { Permission } from '../../common/constants/permissions';
import { Reflector } from '@nestjs/core';
import { IdempotencyKeyRequiredException } from '../../common/errors/domain.exceptions';
import { IdempotencyInterceptor } from '../../common/interceptors/idempotency.interceptor';
import { RegisterDto } from '../auth/dto/register.dto';
import { UpdateRegionDto } from './dto/update-region.dto';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

describe('region API surface (C3a)', () => {
  it('PATCH /users/me/region is idempotent-keyed and needs EDIT_PROFILE', () => {
    const h = UsersController.prototype.updateMyRegion;
    expect(Reflect.getMetadata(IDEMPOTENT_KEY, h)).toBe(true);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, h)).toEqual([Permission.EDIT_PROFILE]);
  });

  it('the real interceptor refuses a PATCH /users/me/region without Idempotency-Key (no method filter)', () => {
    const ic = new IdempotencyInterceptor(new Reflector(), {} as never);
    const ctx = {
      getHandler: () => UsersController.prototype.updateMyRegion,
      getClass: () => UsersController,
      switchToHttp: () => ({
        getRequest: () => ({ method: 'PATCH', originalUrl: '/users/me/region', headers: {}, user: { id: 'u1' }, body: { regionCode: 'VN' } }),
        getResponse: () => ({}),
      }),
    };
    expect(() => ic.intercept(ctx as never, { handle: jest.fn() } as never)).toThrow(IdempotencyKeyRequiredException);
  });

  it('the body takes a non-empty string of at most 8 characters', () => {
    const errs = (v: unknown) => validateSync(plainToInstance(UpdateRegionDto, v as object));
    expect(errs({ regionCode: 'VN' })).toEqual([]);
    expect(errs({}).length).toBeGreaterThan(0);
    expect(errs({ regionCode: '' }).length).toBeGreaterThan(0);
    expect(errs({ regionCode: 12 }).length).toBeGreaterThan(0);
    expect(errs({ regionCode: 'TOOLONGCODE' }).length).toBeGreaterThan(0);
  });

  it('register takes an optional regionCode string', () => {
    const base = { email: 'a@b.co', password: 'Password1' };
    const errs = (v: object) => validateSync(plainToInstance(RegisterDto, v));
    expect(errs(base)).toEqual([]);
    expect(errs({ ...base, regionCode: 'vn' })).toEqual([]);
    expect(errs({ ...base, regionCode: 5 }).length).toBeGreaterThan(0);
    expect(errs({ ...base, regionCode: 'TOOLONGCODE' }).length).toBeGreaterThan(0);
  });

  it('the me profile and the admin / CS user views carry regionCode', () => {
    const user = {
      id: 'u', email: 'e', fullName: null, avatarUrl: null, status: 'ACTIVE',
      roles: ['BUYER'], pendingRoles: null, shopId: null, referrerId: null,
      referralCode: null, mlmRank: 0, referralRateOverride: null, walletPinHash: null,
      regionCode: 'VN',
    };
    const svc = new UsersService({} as never);
    expect(svc.toProfile(user as never).regionCode).toBe('VN');
    expect((svc.toOwnProfile(user as never) as { regionCode: string }).regionCode).toBe('VN');
  });
});
