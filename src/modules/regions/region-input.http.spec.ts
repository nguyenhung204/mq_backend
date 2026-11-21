import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { listenLoopback } from '../../common/testing/loopback';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AdminOrdersController } from '../orders/admin-orders.controller';
import { OrdersController } from '../orders/orders.controller';
import { CheckoutService } from '../orders/checkout/checkout.service';
import { AuthController } from '../auth/auth.controller';
import { AuthCookieService } from '../auth/auth-cookie.service';
import { AuthService } from '../auth/auth.service';
import { UsersController } from '../users/users.controller';
import { UsersProfileService } from '../users/users-profile.service';
import { DsarService } from '../users/dsar.service';
import { UserRole } from '../../common/constants/user-role';
import { RegionsService } from './regions.service';

/**
 * C3a F4 / F8 at the HTTP level: real controllers, the real global ValidationPipe options, the REAL services up to the
 * region lookup (everything after it is a stub that would blow up): a hostile `regionCode` must give 400 REGION_INVALID and
 * never reach the database; the checkout controllers forward the body `regionCode` to the service.
 */
/** Never reach the database and always answer 400 REGION_INVALID (the service lookup rejects them). */
const CODES: Array<[string, unknown]> = [
  ['NUL after a valid code', 'tw\u0000'],
  ['NUL alone', '\u0000'],
  ['NUL inside', 'T\u0000W'],
  ['control character', 'tw\u0007'],
  ['non-ASCII look-alike (long s)', 'ſg'],
  ['full-width', 'ＶＮ'],
  ['digits', 'V1'],
  ['one letter', 'T'],
  ['spaces only', '   '],
];

describe('hostile regionCode over HTTP (C3a)', () => {
  const findOne = jest.fn(async ({ where }: { where: { code: string } }) =>
    ['TW', 'VN', 'MY', 'SG'].includes(where.code)
      ? { code: where.code, enabled: true, ianaTz: 'x' }
      : null,
  );
  const regions = new RegionsService({ findOne } as never);
  let app: INestApplication;
  let baseUrl: string;
  const allowAll = {
    canActivate: (ctx: { switchToHttp: () => { getRequest: () => { user?: unknown } } }) => {
      ctx.switchToHttp().getRequest().user = { id: 'u1', roles: [UserRole.BUYER, UserRole.ADMIN] };
      return true;
    },
  };
  const checkoutSvc = new CheckoutService(
    {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never,
    {} as never, { findById: async () => ({ id: 'b', status: 'ACTIVE' }) } as never, {} as never, {} as never, {} as never, {} as never, {} as never,
    { can: () => true, getScope: () => 'ALL' } as never,
    {} as never, {} as never, regions,
  );
  const profile = new UsersProfileService(
    { changeRegion: jest.fn(async () => ({ from: 'TW', to: 'VN', changed: false })), findByIdOrFail: jest.fn(async () => ({ id: 'u1', roles: ['BUYER'], regionCode: 'TW' })), toOwnProfile: (u: unknown) => u } as never,
    {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never,
    { info: jest.fn() } as never, {} as never, regions,
  );
  const auth = new AuthService(
    {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never,
    {} as never, {} as never, {} as never, regions, {} as never,
  );
  const forwarded = jest.fn();

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [UsersController, AuthController, OrdersController, AdminOrdersController],
      providers: [
        { provide: UsersProfileService, useValue: profile },
        { provide: DsarService, useValue: {} },
        { provide: AuthService, useValue: auth },
        { provide: AuthCookieService, useValue: {} },
        { provide: CheckoutService, useValue: checkoutSvc },
      ],
    })
      .useMocker(() => ({}))
      .overrideGuard(JwtAuthGuard).useValue(allowAll)
      .overrideGuard(PermissionsGuard).useValue({ canActivate: () => true })
      .compile();
    app = mod.createNestApplication();
    // the exact pipe options of src/http-setup.ts
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    baseUrl = await listenLoopback(app);
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    findOne.mockClear();
    forwarded.mockClear();
  });

  const cart = {
    items: [{ variantId: '00000000-0000-4000-8000-000000000001', quantity: 1 }],
    shippingAddress: { fullName: 'a', phone: '1', line1: 'l', city: 'c' },
    paymentMethod: 'OFF_PLATFORM',
  };
  const expectRegionInvalid = (res: request.Response) => {
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('REGION_INVALID');
    expect(findOne).not.toHaveBeenCalled();
  };

  it.each(CODES)('PATCH /users/me/region: %s -> 400 REGION_INVALID, no database lookup', async (_n, v) => {
    expectRegionInvalid(await request(baseUrl).patch('/users/me/region').send({ regionCode: v }));
  });

  it.each(CODES)('POST /orders/checkout: %s -> 400 REGION_INVALID, no database lookup', async (_n, v) => {
    expectRegionInvalid(await request(baseUrl).post('/orders/checkout').send({ ...cart, regionCode: v }));
  });

  it.each(CODES)('POST /admin/orders/checkout: %s -> 400 REGION_INVALID, no database lookup', async (_n, v) => {
    expectRegionInvalid(
      await request(baseUrl).post('/admin/orders/checkout').send({ ...cart, buyerId: '00000000-0000-4000-8000-000000000002', regionCode: v }),
    );
  });

  it.each(CODES)('POST /auth/register: %s -> 400 REGION_INVALID, no database lookup', async (_n, v) => {
    expectRegionInvalid(
      await request(baseUrl).post('/auth/register').send({ email: 'a@b.co', password: 'Password1', regionCode: v }),
    );
  });

  it('an unknown but well-formed code reaches the lookup and is refused with REGION_INVALID', async () => {
    const res = await request(baseUrl).patch('/users/me/region').send({ regionCode: 'us' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('REGION_INVALID');
    expect(findOne).toHaveBeenCalledWith({ where: { code: 'US' } });
  });

  it('too long or empty is refused by the pipe (400) before any service runs', async () => {
    for (const v of ['TWTWTWTWT', '']) {
      const res = await request(baseUrl).patch('/users/me/region').send({ regionCode: v });
      expect(res.status).toBe(400);
    }
    expect(findOne).not.toHaveBeenCalled();
  });

  it('a wrong JSON type is a validation 400 from the pipe (not a 500)', async () => {
    for (const v of [5, {}, [], true]) {
      const res = await request(baseUrl).patch('/users/me/region').send({ regionCode: v });
      expect(res.status).toBe(400);
    }
  });

  it('a valid region in any case passes the lookup (control)', async () => {
    const res = await request(baseUrl).patch('/users/me/region').send({ regionCode: ' vn ' });
    expect(res.status).toBe(200);
    expect(findOne).toHaveBeenCalledWith({ where: { code: 'VN' } });
  });

  describe('the checkout controllers forward the body regionCode to the service (F8)', () => {
    it('buyer and admin routes pass regionCode through', async () => {
      const spy = jest.spyOn(checkoutSvc, 'checkout').mockImplementation((async (...a: unknown[]) => {
        forwarded(a[2]);
        return { message: 'ok', data: {} };
      }) as never);
      const spyAdmin = jest.spyOn(checkoutSvc, 'checkoutAsAdmin').mockImplementation((async (...a: unknown[]) => {
        forwarded(a[3]);
        return { message: 'ok', data: {} };
      }) as never);
      await request(baseUrl).post('/orders/checkout').send({ ...cart, regionCode: 'VN' }).expect(201);
      await request(baseUrl)
        .post('/admin/orders/checkout')
        .send({ ...cart, buyerId: '00000000-0000-4000-8000-000000000002', regionCode: 'SG' })
        .expect(201);
      expect(forwarded.mock.calls[0][0]).toMatchObject({ regionCode: 'VN' });
      expect(forwarded.mock.calls[1][0]).toMatchObject({ regionCode: 'SG' });
      spy.mockRestore();
      spyAdmin.mockRestore();
    });
  });
});
