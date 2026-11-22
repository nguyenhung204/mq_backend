import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { listenLoopback } from '../../common/testing/loopback';
import { Permission } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import { IDEMPOTENT_KEY } from '../../common/decorators/idempotent.decorator';
import { PERMISSIONS_KEY } from '../../common/decorators/require-permissions.decorator';
import { IdempotencyKeyRequiredException } from '../../common/errors/domain.exceptions';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { IdempotencyInterceptor } from '../../common/interceptors/idempotency.interceptor';
import { AdminSubAccountsController } from './admin-sub-accounts.controller';
import { SubAccountsController } from './sub-accounts.controller';
import { SubAccountsService } from './sub-accounts.service';

/** C4 HTTP surface: real controllers + the global pipe options; the service is a mock so only the edge is under test. */
describe('sub-account routes (C4)', () => {
  const OWNER = { id: '00000000-0000-4000-8000-0000000000aa', email: 'o@x.io', roles: [UserRole.BUYER] };
  const ID = '00000000-0000-4000-8000-0000000000bb';
  const svc = {
    createByOwner: jest.fn(async () => ({ message: 'ok', data: {} })),
    createByAdmin: jest.fn(async () => ({ message: 'ok', data: {} })),
    listMine: jest.fn(async () => ({ message: 'ok', data: {} })),
    createInvite: jest.fn(async () => ({ message: 'ok', data: {} })),
    listInvites: jest.fn(async () => ({ message: 'ok', data: {} })),
    revokeInvite: jest.fn(async () => ({ message: 'ok', data: {} })),
    withdraw: jest.fn(async () => ({ message: 'ok', data: {} })),
    adminDiscard: jest.fn(async () => ({ message: 'ok', data: {} })),
    tree: jest.fn(async () => ({ message: 'ok', data: {} })),
    rootOf: jest.fn(async () => ({ message: 'ok', data: {} })),
  };
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [SubAccountsController, AdminSubAccountsController],
      providers: [{ provide: SubAccountsService, useValue: svc }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: { switchToHttp: () => { getRequest: () => { user?: unknown } } }) => {
          ctx.switchToHttp().getRequest().user = OWNER;
          return true;
        },
      })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    baseUrl = await listenLoopback(app);
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => jest.clearAllMocks());

  const http = () => request(baseUrl);

  it('every write route is @Idempotent and the real interceptor refuses it without Idempotency-Key', () => {
    const writes: Array<[new (...args: never[]) => object, string, string]> = [
      [SubAccountsController, 'create', 'POST'],
      [SubAccountsController, 'createInvite', 'POST'],
      [SubAccountsController, 'revokeInvite', 'DELETE'],
      [SubAccountsController, 'withdraw', 'DELETE'],
      [AdminSubAccountsController, 'discardPending', 'POST'],
      [AdminSubAccountsController, 'create', 'POST'],
    ];
    const ic = new IdempotencyInterceptor(new Reflector(), {} as never);
    for (const [cls, name, method] of writes) {
      const handler = (cls.prototype as Record<string, () => void>)[name];
      expect(Reflect.getMetadata(IDEMPOTENT_KEY, handler)).toBe(true);
      const ctx = {
        getHandler: () => handler,
        getClass: () => cls,
        switchToHttp: () => ({
          getRequest: () => ({ method, originalUrl: '/x', headers: {}, user: { id: 'u1' }, body: {} }),
          getResponse: () => ({}),
        }),
      };
      expect(() => ic.intercept(ctx as never, { handle: jest.fn() } as never)).toThrow(IdempotencyKeyRequiredException);
    }
  });

  it('permissions: owner routes need the SELF permissions, staff create needs CREATE_SUB_ACCOUNT_FOR, staff reads need VIEW_USERS', () => {
    const perms = (cls: new (...args: never[]) => object, name: string) =>
      Reflect.getMetadata(PERMISSIONS_KEY, (cls.prototype as Record<string, () => void>)[name]);
    expect(perms(SubAccountsController, 'create')).toEqual([Permission.CREATE_SUB_ACCOUNT]);
    expect(perms(SubAccountsController, 'createInvite')).toEqual([Permission.CREATE_SUB_ACCOUNT]);
    expect(perms(SubAccountsController, 'revokeInvite')).toEqual([Permission.CREATE_SUB_ACCOUNT]);
    expect(perms(SubAccountsController, 'withdraw')).toEqual([Permission.CREATE_SUB_ACCOUNT]);
    expect(perms(AdminSubAccountsController, 'discardPending')).toEqual([Permission.CREATE_SUB_ACCOUNT_FOR]);
    expect(perms(SubAccountsController, 'list')).toEqual([Permission.VIEW_SUB_ACCOUNTS]);
    expect(perms(SubAccountsController, 'listInvites')).toEqual([Permission.VIEW_SUB_ACCOUNTS]);
    expect(perms(AdminSubAccountsController, 'create')).toEqual([Permission.CREATE_SUB_ACCOUNT_FOR]);
    expect(perms(AdminSubAccountsController, 'tree')).toEqual([Permission.VIEW_USERS]);
    expect(perms(AdminSubAccountsController, 'root')).toEqual([Permission.VIEW_USERS]);
  });

  it('owner creation and invite creation are rate limited (throttler metadata)', () => {
    for (const name of ['create', 'createInvite', 'withdraw']) {
      const h = (SubAccountsController.prototype as unknown as Record<string, () => void>)[name];
      expect(Reflect.getMetadata('THROTTLER:LIMITdefault', h)).toBeLessThanOrEqual(10);
      expect(Reflect.getMetadata('THROTTLER:TTLdefault', h)).toBe(60_000);
    }
  });

  it('IDOR by construction: the owner routes act on the signed-in account; no body or query field can name another account', async () => {
    await http().post('/sub-accounts').send({ email: 'a@b.co' }).expect(201);
    expect(svc.createByOwner).toHaveBeenCalledWith(OWNER, expect.objectContaining({ email: 'a@b.co' }));
    for (const extra of ['parentId', 'parentAccountId', 'accountId', 'userId', 'rootAccountId']) {
      const res = await http().post('/sub-accounts').send({ email: 'a@b.co', [extra]: ID });
      expect(res.status).toBe(400); // forbidNonWhitelisted
    }
    expect(svc.createByOwner).toHaveBeenCalledTimes(1);
    await http().get(`/sub-accounts?accountId=${ID}`).expect(400);
    await http().get('/sub-accounts?page=2&pageSize=5').expect(200);
    expect(svc.listMine).toHaveBeenCalledWith(OWNER, { page: 2, pageSize: 5 });
  });

  it('body validation: hostile emails, NUL, long text, region length; the admin body needs a reason', async () => {
    const bad = ['', 'nope', 'a@b', ' ', 'a@b.co\u0000', `${'x'.repeat(320)}@b.co`, 5, null];
    for (const email of bad) {
      expect((await http().post('/sub-accounts').send({ email })).status).toBe(400);
    }
    expect((await http().post('/sub-accounts').send({ email: 'a@b.co', fullName: 'n\u0000' })).status).toBe(400);
    expect((await http().post('/sub-accounts').send({ email: 'a@b.co', fullName: 'x'.repeat(201) })).status).toBe(400);
    expect((await http().post('/sub-accounts').send({ email: 'a@b.co', regionCode: 'TOOLONGCODE' })).status).toBe(400);
    expect(svc.createByOwner).not.toHaveBeenCalled();
    await http().post('/sub-accounts').send({ email: ' Padded@B.co ', fullName: ' N ', regionCode: 'vn' }).expect(201);
    expect(svc.createByOwner).toHaveBeenCalledWith(OWNER, { email: 'Padded@B.co', fullName: 'N', regionCode: 'vn' });

    const adminUrl = `/admin/accounts/${ID}/sub-accounts`;
    for (const reason of [undefined, '', '  ', 'ab', 'x'.repeat(501), 'bad\u0000reason']) {
      expect((await http().post(adminUrl).send({ email: 'a@b.co', reason })).status).toBe(400);
    }
    expect(svc.createByAdmin).not.toHaveBeenCalled();
    await http().post(adminUrl).send({ email: 'a@b.co', reason: ' client request ' }).expect(201);
    expect(svc.createByAdmin).toHaveBeenCalledWith(OWNER, ID, { email: 'a@b.co', reason: 'client request' });
    expect((await http().post('/admin/accounts/not-a-uuid/sub-accounts').send({ email: 'a@b.co', reason: 'xxx' })).status).toBe(400);
  });

  it('admin reads: tree bounds and uuid params; invites: static paths are matched before :id', async () => {
    await http().get(`/admin/accounts/${ID}/sub-accounts`).expect(200);
    expect(svc.tree).toHaveBeenCalledWith(ID, { maxDepth: 20, limit: 200 });
    await http().get(`/admin/accounts/${ID}/sub-accounts?maxDepth=3&limit=10`).expect(200);
    expect(svc.tree).toHaveBeenLastCalledWith(ID, { maxDepth: 3, limit: 10 });
    for (const q of ['maxDepth=0', 'maxDepth=51', 'limit=0', 'limit=1001', 'limit=x']) {
      expect((await http().get(`/admin/accounts/${ID}/sub-accounts?${q}`)).status).toBe(400);
    }
    await http().get(`/admin/accounts/${ID}/root`).expect(200);
    expect(svc.rootOf).toHaveBeenCalledWith(ID);
    await http().get('/sub-accounts/invites').expect(200);
    expect(svc.listInvites).toHaveBeenCalledTimes(1);
    expect(svc.listMine).not.toHaveBeenCalled();
    await http().delete(`/sub-accounts/invites/${ID}`).expect(200);
    expect(svc.revokeInvite).toHaveBeenCalledWith(OWNER, ID);
    expect((await http().delete('/sub-accounts/invites/xyz')).status).toBe(400);
  });

  it('withdraw takes only a uuid from the path (own children only is enforced in the service); the admin discard needs a reason', async () => {
    await http().delete(`/sub-accounts/${ID}`).expect(200);
    expect(svc.withdraw).toHaveBeenCalledWith(OWNER, ID);
    expect((await http().delete('/sub-accounts/not-a-uuid')).status).toBe(400);
    // the static `invites` path is not swallowed by `:id`
    await http().delete(`/sub-accounts/invites/${ID}`).expect(200);
    expect(svc.revokeInvite).toHaveBeenCalledWith(OWNER, ID);
    const url = `/admin/accounts/${ID}/discard-pending`;
    for (const reason of [undefined, '', 'ab', 'x'.repeat(501), 'bad\u0000']) {
      expect((await http().post(url).send({ reason })).status).toBe(400);
    }
    expect(svc.adminDiscard).not.toHaveBeenCalled();
    await http().post(url).send({ reason: ' owner asked ' }).expect(200);
    expect(svc.adminDiscard).toHaveBeenCalledWith(OWNER, ID, 'owner asked');
  });
});
