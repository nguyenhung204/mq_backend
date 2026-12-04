import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { WalletTxReason } from '../../common/constants/wallet.constants';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { IdempotencyInterceptor } from '../../common/interceptors/idempotency.interceptor';
import { listenLoopback } from '../../common/testing/loopback';
import { RedisService } from '../../infra/redis/redis.service';
import { User } from '../users/entities/user.entity';
import { AdminWalletController } from './admin-wallet.controller';
import { AdminWalletPayoutsController } from './admin-wallet-payouts.controller';
import { PayoutRequest } from './entities/payout-request.entity';
import { WalletTransaction } from './entities/wallet-transaction.entity';
import { WalletAdjustService } from './wallet-adjust.service';
import { WalletPayoutService } from './wallet-payout.service';
import { WalletController } from './wallet.controller';
import { WalletService } from './wallet.service';
import {
  balances,
  closeMoneyEnv,
  fund,
  globalViolations,
  MoneyEnv,
  oc,
  openMoneyEnv,
  withdraw,
} from './wallet-money.fixture';

/**
 * Area B, idempotency at the HTTP edge (Idempotency-Key + Redis) over the real services and Postgres.
 * Rule source: idempotency.interceptor.ts (same key + same body = replay; same key + other body = 422; in progress = 409;
 * failed request frees the key), @Idempotent() on POST /wallet/transfer, /wallet/withdraw, /admin/wallet/adjust,
 * /admin/wallet/payouts/:id/process.
 *
 * Traceability:
 *  B-IDEM-1 replay returns the stored answer, money moves once   'transfer replay', 'withdraw replay'
 *  B-IDEM-2 concurrent duplicates: one execution               'concurrent duplicates'
 *  B-IDEM-3 same key other body -> 422, no side effect         'other body'
 *  B-IDEM-4 failed request releases the key                    'failed request'
 *  B-IDEM-5 key missing/invalid -> 400, no side effect         'key required'
 *  B-IDEM-6 admin adjust and payout process are idempotent     'admin adjust', 'process'
 *  B-IDEM-7 amounts bad at the edge never reach the ledger     'bad amounts'
 */
const RUN = Boolean(process.env.TEST_DB_URL && process.env.TEST_REDIS_URL);
(RUN ? describe : describe.skip)('wallet money idempotency (HTTP + Redis + real PG)', () => {
  let env: MoneyEnv;
  let redis: RedisService;
  let app: INestApplication;
  let url: string;

  const emails = new Map<string, string>(); // email -> id
  const userEmail = (id: string) => `${id}@e.io`;
  const mkUser = (): string => {
    const id = randomUUID();
    emails.set(userEmail(id), id);
    return id;
  };
  const key = () => `k-${randomUUID()}`;

  beforeAll(async () => {
    env = await openMoneyEnv('t_money_idem');
    redis = new RedisService({ getOrThrow: () => process.env.TEST_REDIS_URL as string } as never);
    await redis.raw.ping();
    const usersStub = {
      findByIdOrFail: async (id: string) => ({ id, email: userEmail(id), status: UserStatus.ACTIVE, walletPinHash: 'h', roles: [UserRole.BUYER] }) as unknown as User,
      findActiveByEmail: async (email: string) => {
        const id = emails.get(email);
        return id ? ({ id, email, fullName: 'N', status: UserStatus.ACTIVE } as unknown as User) : null;
      },
    };
    const walletService = new WalletService(
      env.ledger,
      usersStub as never,
      { hash: jest.fn(), verify: jest.fn().mockResolvedValue(true) } as never,
      { generateCode: jest.fn(), saveWalletPinOtp: jest.fn(), verifyWalletPinOtp: jest.fn(), clearWalletPinOtp: jest.fn(), getTtlMinutes: jest.fn(() => 10) } as never,
      { send: jest.fn() } as never,
      { toUser: jest.fn().mockResolvedValue(undefined) } as never,
      { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never,
      { isDescendantOf: jest.fn().mockResolvedValue(true), listDownline: jest.fn() } as never,
      env.ds.getRepository(WalletTransaction),
      { getPointUsdValue: jest.fn().mockResolvedValue(0.99999) } as never,
      { begin: jest.fn().mockResolvedValue(1), finish: jest.fn() } as never,
    );
    const mod = await Test.createTestingModule({
      controllers: [WalletController, AdminWalletController, AdminWalletPayoutsController],
      providers: [
        { provide: WalletService, useValue: walletService },
        { provide: WalletPayoutService, useValue: env.payouts },
        { provide: WalletAdjustService, useValue: env.adjust },
        { provide: RedisService, useValue: redis },
        Reflector,
        IdempotencyInterceptor,
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: { switchToHttp: () => { getRequest: () => { user?: unknown; headers: Record<string, string> } } }) => {
          const req = ctx.switchToHttp().getRequest();
          const id = req.headers['x-test-user'];
          const admin = req.headers['x-test-admin'] === '1';
          req.user = { id, email: userEmail(id), roles: [admin ? UserRole.SUPER_ADMIN : UserRole.BUYER], status: UserStatus.ACTIVE };
          return true;
        },
      })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalInterceptors(app.get(IdempotencyInterceptor));
    await app.init();
    url = await listenLoopback(app);
  }, 60000);
  afterAll(async () => {
    if (app) await app.close();
    else if (redis && redis.raw.status !== 'end') await redis.onModuleDestroy().catch(() => undefined);
    await closeMoneyEnv(env);
  });
  beforeEach(() => {
    env.gateway.calls.length = 0;
    env.gateway.mode = 'ok';
    env.gateway.gate = null;
  });
  afterEach(async () => {
    expect(await globalViolations(env.ds)).toEqual([]);
  });

  const asUser = (u: string) => ({ 'x-test-user': u });
  const post = (path: string, who: Record<string, string>, k: string | null, body: unknown) => {
    let r = request(url).post(path).set(who);
    if (k !== null) r = r.set('Idempotency-Key', k);
    return r.send(body as object);
  };
  const transferBody = (to: string, amount: unknown) => ({ email: userEmail(to), amount, pin: '123456' });
  const wdBody = (amount: unknown) => ({ amount, bankInfo: { bankName: 'B', accountNumber: '1', accountName: 'N' }, pin: '123456' });

  it('transfer replay: same key + body twice -> same answer, money moved once', async () => {
    const [a, b] = [mkUser(), mkUser()];
    await fund(env, a, '10000.00');
    await env.ledger.ensureWallet(b);
    const k = key();
    const r1 = await post('/wallet/transfer', asUser(a), k, transferBody(b, '3000.00'));
    const r2 = await post('/wallet/transfer', asUser(a), k, transferBody(b, '3000.00'));
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect(r2.body).toEqual(r1.body);
    expect((await balances(env, a)).avail).toBe('7000.00');
    expect((await balances(env, b)).avail).toBe('3000.00');
    expect(await env.ds.getRepository(WalletTransaction).countBy({ userId: a, reason: WalletTxReason.P2P })).toBe(1);
  });

  it('withdraw replay: same key + body -> one payout, one freeze; a NEW key is a new withdrawal', async () => {
    const u = mkUser();
    await fund(env, u, '100.00');
    const k = key();
    const r1 = await post('/wallet/withdraw', asUser(u), k, wdBody('40.00'));
    const r2 = await post('/wallet/withdraw', asUser(u), k, wdBody('40.00'));
    expect([r1.status, r2.status]).toEqual([201, 201]);
    expect(r2.body.data.id).toBe(r1.body.data.id);
    expect(await env.ds.getRepository(PayoutRequest).countBy({ userId: u })).toBe(1);
    expect(await balances(env, u)).toEqual({ avail: '60.00', frozen: '40.00' });
    const r3 = await post('/wallet/withdraw', asUser(u), key(), wdBody('40.00'));
    expect(r3.status).toBe(201);
    expect(await balances(env, u)).toEqual({ avail: '20.00', frozen: '80.00' });
  });

  it('concurrent duplicates (x8, same key): the money moves once; others replay or get 409 in-progress', async () => {
    for (let round = 0; round < 3; round++) {
      const u = mkUser();
      await fund(env, u, '100.00');
      const k = key();
      const res = await Promise.all(Array.from({ length: 8 }, () => post('/wallet/withdraw', asUser(u), k, wdBody('60.00'))));
      for (const r of res) expect([201, 409]).toContain(r.status);
      expect(res.some((r) => r.status === 201)).toBe(true);
      expect(await env.ds.getRepository(PayoutRequest).countBy({ userId: u })).toBe(1);
      expect(await balances(env, u)).toEqual({ avail: '40.00', frozen: '60.00' });
    }
  });

  it('other body: same key with a different amount -> 422, nothing executed', async () => {
    const [a, b] = [mkUser(), mkUser()];
    await fund(env, a, '10000.00');
    await env.ledger.ensureWallet(b);
    const k = key();
    expect((await post('/wallet/transfer', asUser(a), k, transferBody(b, '1000.00'))).status).toBe(200);
    const bad = await post('/wallet/transfer', asUser(a), k, transferBody(b, '9000.00'));
    expect(bad.status).toBe(422);
    expect((await balances(env, a)).avail).toBe('9000.00');
  });

  it('same key from another user is a different operation (key is scoped per user)', async () => {
    const [a, c, b] = [mkUser(), mkUser(), mkUser()];
    await fund(env, a, '1000.00');
    await fund(env, c, '1000.00');
    await env.ledger.ensureWallet(b);
    const k = key();
    expect((await post('/wallet/transfer', asUser(a), k, transferBody(b, '1000.00'))).status).toBe(200);
    expect((await post('/wallet/transfer', asUser(c), k, transferBody(b, '1000.00'))).status).toBe(200);
    expect((await balances(env, b)).avail).toBe('2000.00');
  });

  it('failed request releases the key: after the top-up the same key + body runs', async () => {
    const u = mkUser();
    await fund(env, u, '10.00');
    const k = key();
    const r1 = await post('/wallet/withdraw', asUser(u), k, wdBody('50.00'));
    expect(r1.status).toBe(400); // WALLET_INSUFFICIENT_BALANCE
    expect(await env.ds.getRepository(PayoutRequest).countBy({ userId: u })).toBe(0);
    await fund(env, u, '40.00');
    const r2 = await post('/wallet/withdraw', asUser(u), k, wdBody('50.00'));
    expect(r2.status).toBe(201);
    expect(await balances(env, u)).toEqual({ avail: '0.00', frozen: '50.00' });
  });

  it('key required: missing / bad characters / too long -> 400, nothing executed', async () => {
    const [a, b] = [mkUser(), mkUser()];
    await fund(env, a, '10000.00');
    await env.ledger.ensureWallet(b);
    for (const k of [null, 'has space', 'bad/slash', 'x'.repeat(129)]) {
      const r = await post('/wallet/transfer', asUser(a), k, transferBody(b, '1000.00'));
      expect({ k: k && k.slice(0, 12), status: r.status }).toEqual({ k: k && k.slice(0, 12), status: 400 });
    }
    expect((await balances(env, a)).avail).toBe('10000.00');
  });

  it('bad amounts at the edge: 400, nothing written (transfer, withdraw, adjust)', async () => {
    const [a, b, adm] = [mkUser(), mkUser(), mkUser()];
    await fund(env, a, '100.00');
    await env.ledger.ensureWallet(b);
    const txBefore = await env.ds.getRepository(WalletTransaction).count();
    const bads: unknown[] = ['0', '0.00', '-1', '-0.01', 'NaN', 'Infinity', '1e5', '1.005', '', ' ', null, 'abc', '1000000000000.00', 0, -5, true, [], {}];
    for (const bad of bads) {
      const t = await post('/wallet/transfer', asUser(a), key(), transferBody(b, bad));
      const w = await post('/wallet/withdraw', asUser(a), key(), wdBody(bad));
      expect({ bad, t: t.status, w: w.status }).toEqual({ bad, t: 400, w: 400 });
    }
    // JSON numbers that overflow to Infinity / NaN-like text are sent as raw JSON
    const raw = await request(url).post('/wallet/transfer').set(asUser(a)).set('Idempotency-Key', key()).set('Content-Type', 'application/json')
      .send(`{"email":"${userEmail(b)}","amount":1e999,"pin":"123456"}`);
    expect(raw.status).toBe(400);
    for (const bad of ['0', '0.00', '-0', 'NaN', 'Infinity', '1000000.01', '-1000000.01', '1.001', '', null, 'x']) {
      const r = await post('/admin/wallet/adjust', { ...asUser(adm), 'x-test-admin': '1' }, key(), { userId: a, amount: bad });
      expect({ bad, status: r.status }).toEqual({ bad, status: 400 });
    }
    expect(await env.ds.getRepository(WalletTransaction).count()).toBe(txBefore);
    expect((await balances(env, a)).avail).toBe('100.00');
  });

  it('admin adjust: same key twice credits once; no key -> 400; a different key is a second adjustment', async () => {
    const [adm, u] = [mkUser(), mkUser()];
    await env.ledger.ensureWallet(u);
    const who = { ...asUser(adm), 'x-test-admin': '1' };
    const k = key();
    const r1 = await post('/admin/wallet/adjust', who, k, { userId: u, amount: '12', note: 'once' });
    const r2 = await post('/admin/wallet/adjust', who, k, { userId: u, amount: '12', note: 'once' });
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect(r2.body).toEqual(r1.body);
    expect((await balances(env, u)).avail).toBe('12.00');
    expect((await post('/admin/wallet/adjust', who, null, { userId: u, amount: '1.00' })).status).toBe(400);
    expect((await post('/admin/wallet/adjust', who, key(), { userId: u, amount: '1.00' })).status).toBe(200);
    expect((await balances(env, u)).avail).toBe('13.00');
    // concurrent same key
    const k2 = key();
    const res = await Promise.all(Array.from({ length: 5 }, () => post('/admin/wallet/adjust', who, k2, { userId: u, amount: '2.00' })));
    for (const r of res) expect([200, 409]).toContain(r.status);
    expect(oc((await balances(env, u)).avail)).toBe(1500n);
  });

  it('process over HTTP: same key twice and 4 different keys in parallel -> the bank is called once', async () => {
    const [adm, u1, u2] = [mkUser(), mkUser(), mkUser()];
    const who = { ...asUser(adm), 'x-test-admin': '1' };
    await fund(env, u1, '20.00');
    const id1 = await withdraw(env, u1, '20.00');
    await env.payouts.approve({ id: adm, email: 'a', roles: [UserRole.SUPER_ADMIN], status: UserStatus.ACTIVE } as never, id1);
    const k = key();
    const p1 = await post(`/admin/wallet/payouts/${id1}/process`, who, k, {});
    const p2 = await post(`/admin/wallet/payouts/${id1}/process`, who, k, {});
    expect([p1.status, p2.status]).toEqual([200, 200]);
    expect(p2.body).toEqual(p1.body);
    expect(env.gateway.calls).toEqual([id1]);

    await fund(env, u2, '20.00');
    const id2 = await withdraw(env, u2, '20.00');
    await env.payouts.approve({ id: adm, email: 'a', roles: [UserRole.SUPER_ADMIN], status: UserStatus.ACTIVE } as never, id2);
    env.gateway.calls.length = 0;
    const res = await Promise.all(Array.from({ length: 4 }, () => post(`/admin/wallet/payouts/${id2}/process`, who, key(), {})));
    expect(res.filter((r) => r.status === 200)).toHaveLength(1);
    expect(res.filter((r) => r.status === 409)).toHaveLength(3);
    expect(env.gateway.calls).toEqual([id2]);
    expect(await balances(env, u2)).toEqual({ avail: '0.00', frozen: '0.00' });
  });
});
