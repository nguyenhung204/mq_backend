import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { listenLoopback } from '../../common/testing/loopback';
import { UserRole } from '../../common/constants/user-role';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { IdempotencyInterceptor } from '../../common/interceptors/idempotency.interceptor';
import { ResponseInterceptor } from '../../common/interceptors/response.interceptor';
import { RbacService } from '../../common/rbac/rbac.service';
import { fakeRedis } from '../../common/testing/fake-redis';
import { openSubAccountsDb, SubAccountsKit } from '../../common/testing/sub-accounts-kit';
import { SubAccountBudgetService } from './sub-account-budget.service';
import { SubAccountsController } from './sub-accounts.controller';
import { SubAccountsService } from './sub-accounts.service';

/**
 * Review round 1 (M2): the documented GET /sub-accounts contract through the REAL response interceptor, the real service
 * and Postgres (the earlier HTTP spec mocked both, so it could not see the interceptor drop the counters). Also the invite
 * token and the idempotency store: the one-time token is never kept in Redis.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('sub-account responses through the real interceptors (HTTP, real DB)', () => {
  jest.setTimeout(120000);
  let kit: SubAccountsKit;
  let app: INestApplication;
  let baseUrl: string;
  let redis: any;
  let owner: string;
  const auth = { sendResetOtp: jest.fn(async () => true) };
  const h = () => ({ 'x-uid': owner, 'x-roles': 'BUYER' });

  beforeAll(async () => {
    kit = await openSubAccountsDb('t_subresp');
    // an in-memory stand-in for the RedisService subset the idempotency interceptor and the budget use
    const base = fakeRedis();
    redis = Object.assign(base, {
      setJson: async (k: string, v: unknown) => void base.store.set(k, JSON.stringify(v)),
      setNxJson: async (k: string, v: unknown) => {
        if (base.store.has(k)) return false;
        base.store.set(k, JSON.stringify(v));
        return true;
      },
      getJson: async (k: string) => (base.store.has(k) ? JSON.parse(base.store.get(k)!) : null),
      del: async (...ks: string[]) => ks.forEach((k) => base.store.delete(k)),
    });
    const svc = new SubAccountsService(
      kit.ds, kit.core, kit.settings, { hash: async (v: string) => `h:${v}` } as never, auth as never, kit.audit,
      new SubAccountBudgetService(redis, kit.settings),
    );
    const reflector = new Reflector();
    const mod = await Test.createTestingModule({
      controllers: [SubAccountsController],
      providers: [{ provide: SubAccountsService, useValue: svc }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: { switchToHttp: () => { getRequest: () => { headers: Record<string, string>; user?: unknown } } }) => {
          const r = ctx.switchToHttp().getRequest();
          r.user = { id: r.headers['x-uid'], email: 'o@x.io', roles: [r.headers['x-roles']] };
          return true;
        },
      })
      .overrideGuard(PermissionsGuard)
      .useValue(new PermissionsGuard(reflector, new RbacService()))
      .compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    // the interceptors the real app registers (response envelope, idempotency)
    app.useGlobalInterceptors(
      new ResponseInterceptor(reflector, { signPrivateUrlsIn: async (d: unknown) => d } as never),
      new IdempotencyInterceptor(reflector, redis),
    );
    await app.init();
    baseUrl = await listenLoopback(app);
  });
  beforeEach(async () => {
    owner = await kit.mkUser(); // a fresh owner per test: counters are asserted exactly
    auth.sendResetOtp.mockClear();
  });
  afterAll(async () => {
    await app.close();
    await kit.close();
  });

  it('GET /sub-accounts returns the list in data and the counter, the cap and the pending count in meta', async () => {
    for (let i = 0; i < 2; i += 1) {
      await kit.core.createUnder(owner, { email: `a${i}${randomUUID().slice(0, 6)}@x.io`, passwordHash: 'h' }, 'ADMIN', { id: owner });
    }
    await kit.core.createUnder(owner, { email: `p${randomUUID().slice(0, 6)}@x.io`, passwordHash: 'h' }, 'OWNER', { id: owner });
    const res = await request(baseUrl).get('/sub-accounts?page=1&pageSize=2').set(h());
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.meta).toEqual({ page: 1, pageSize: 2, total: 3, totalPages: 2, subAccountCount: 3, cap: 100, pendingCount: 1 });
    const second = await request(baseUrl).get('/sub-accounts?page=2&pageSize=2').set(h());
    expect(second.body.data).toHaveLength(1);
    expect(second.body.data[0].status).toBe('PENDING_ACTIVATION');
    expect(Object.keys(second.body.data[0]).sort()).toEqual(['createdAt', 'email', 'fullName', 'id', 'regionCode', 'status', 'subAccountCount']);
  });

  it('the one-time invite token is returned once and is NOT kept in the idempotency store; a replay returns null for it', async () => {
    const key = { 'Idempotency-Key': `inv-${randomUUID()}` };
    const first = await request(baseUrl).post('/sub-accounts/invites').set(h()).set(key);
    expect(first.status).toBe(201);
    const token: string = first.body.data.token;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = [...redis.store.values()].join('|');
    expect(stored).toContain(first.body.data.id); // the record exists...
    expect(stored).not.toContain(token); // ...without the secret
    const replay = await request(baseUrl).post('/sub-accounts/invites').set(h()).set(key);
    expect(replay.status).toBe(201);
    expect(replay.body.data.id).toBe(first.body.data.id);
    expect(replay.body.data.token).toBeNull();
  });

  it('create over HTTP: PENDING_ACTIVATION in the response, no code or password anywhere in it', async () => {
    const res = await request(baseUrl)
      .post('/sub-accounts')
      .set(h())
      .set({ 'Idempotency-Key': `c-${randomUUID()}` })
      .send({ email: `n${randomUUID().slice(0, 8)}@x.io` });
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('PENDING_ACTIVATION');
    expect(JSON.stringify(res.body)).not.toMatch(/password|"code"|"otp"/i);
    expect(auth.sendResetOtp).toHaveBeenCalledTimes(1);
  });

  it('staff roles are still refused on the owner routes (real guard against the real matrix)', async () => {
    for (const role of [UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.CS]) {
      const res = await request(baseUrl).get('/sub-accounts').set({ 'x-uid': owner, 'x-roles': role });
      expect(res.status).toBe(403);
    }
  });
});
