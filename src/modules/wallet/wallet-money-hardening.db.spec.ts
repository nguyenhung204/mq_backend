import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { WALLET_CURRENCY_PTS, WalletTxReason } from '../../common/constants/wallet.constants';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { IdempotencyInterceptor } from '../../common/interceptors/idempotency.interceptor';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { listenLoopback } from '../../common/testing/loopback';
import { RedisService } from '../../infra/redis/redis.service';
import { User } from '../users/entities/user.entity';
import { WalletTransaction } from './entities/wallet-transaction.entity';
import { Wallet } from './entities/wallet.entity';
import { PayoutRequest } from './entities/payout-request.entity';
import { WalletController } from './wallet.controller';
import { WalletLedgerService } from './wallet-ledger.service';
import { WalletPayoutService } from './wallet-payout.service';
import { WalletService } from './wallet.service';

const RUN_DB = Boolean(process.env.TEST_DB_URL && process.env.TEST_REDIS_URL);
const describeDb = RUN_DB ? describe : describe.skip;

describeDb('Wallet money hardening E2E (real PG16 + Redis 7)', () => {
  let ds: DataSource;
  let redisService: RedisService;
  let app: INestApplication;
  let baseUrl: string;
  let ledger: WalletLedgerService;

  const USER_A = '10000000-0000-4000-8000-000000000001';
  const USER_B = '10000000-0000-4000-8000-000000000002';

  beforeAll(async () => {
    ds = await openScratchDb('wallet_money_hardening', {
      entities: [Wallet, WalletTransaction, PayoutRequest],
      synchronize: true,
    });
    redisService = new RedisService({
      getOrThrow: () => process.env.TEST_REDIS_URL as string,
    } as never);
    await redisService.raw.ping();

    const walletRepo = ds.getRepository(Wallet);
    const txRepo = ds.getRepository(WalletTransaction);
    ledger = new WalletLedgerService(walletRepo, txRepo);

    const usersStub = {
      findByIdOrFail: async (id: string) =>
        ({
          id,
          email: id === USER_A ? 'a@example.com' : 'b@example.com',
          status: UserStatus.ACTIVE,
          walletPinHash: 'hash',
          roles: [UserRole.BUYER],
        }) as unknown as User,
      findActiveByEmail: async (email: string) =>
        email === 'b@example.com'
          ? ({
              id: USER_B,
              email: 'b@example.com',
              fullName: 'User B',
              status: UserStatus.ACTIVE,
            } as unknown as User)
          : null,
    };

    const walletService = new WalletService(
      ledger,
      usersStub as never,
      { hash: jest.fn(), verify: jest.fn().mockResolvedValue(true) } as never,
      {
        generateCode: jest.fn(),
        saveWalletPinOtp: jest.fn(),
        verifyWalletPinOtp: jest.fn(),
        clearWalletPinOtp: jest.fn(),
        getTtlMinutes: jest.fn(() => 10),
      } as never,
      { send: jest.fn() } as never,
      { toUser: jest.fn().mockResolvedValue(undefined) } as never,
      { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never,
      { isDescendantOf: jest.fn().mockResolvedValue(true), listDownline: jest.fn() } as never,
      txRepo,
      { getPointUsdValue: jest.fn().mockResolvedValue(0.99999) } as never,
      { begin: jest.fn().mockResolvedValue(1), finish: jest.fn() } as never,
    );

    const mod = await Test.createTestingModule({
      controllers: [WalletController],
      providers: [
        { provide: WalletService, useValue: walletService },
        { provide: WalletPayoutService, useValue: {} },
        { provide: RedisService, useValue: redisService },
        Reflector,
        IdempotencyInterceptor,
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: {
          switchToHttp: () => { getRequest: () => { user?: unknown } };
        }) => {
          ctx.switchToHttp().getRequest().user = {
            id: USER_A,
            email: 'a@example.com',
            roles: [UserRole.BUYER],
            status: UserStatus.ACTIVE,
          };
          return true;
        },
      })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = mod.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalInterceptors(app.get(IdempotencyInterceptor));
    await app.init();
    baseUrl = await listenLoopback(app);
  }, 30000);

  afterAll(async () => {
    if (app) await app.close();
    else if (redisService && redisService.raw.status !== 'end') {
      await redisService.onModuleDestroy().catch(() => undefined);
    }
    if (ds) await dropScratchDb(ds);
  });

  beforeEach(async () => {
    await ds.getRepository(WalletTransaction).createQueryBuilder().delete().execute();
    await ds.getRepository(Wallet).createQueryBuilder().delete().execute();
    await ledger.credit({
      userId: USER_A,
      amount: '10000.00',
      reason: WalletTxReason.ADJUST,
    });
    await ledger.ensureWallet(USER_B);
  });

  it('400 on invalid amounts leaves 0 DB side effects', async () => {
    const beforeWallets = await ds.getRepository(Wallet).find();
    const beforeTxCount = await ds.getRepository(WalletTransaction).count();

    for (const bad of ['', '0', '-5', '0.001', '1.005', '1e5', '1000000000000.00']) {
      const res = await request(baseUrl)
        .post('/wallet/transfer')
        .set('Idempotency-Key', `bad-${String(bad)}-${Date.now()}`)
        .send({ email: 'b@example.com', amount: bad, pin: '123456' });
      expect(res.status).toBe(400);
    }

    const afterWallets = await ds.getRepository(Wallet).find();
    const afterTxCount = await ds.getRepository(WalletTransaction).count();
    expect(afterTxCount).toBe(beforeTxCount);
    expect(afterWallets.find((w) => w.userId === USER_A)?.availableBalance).toBe(
      beforeWallets.find((w) => w.userId === USER_A)?.availableBalance,
    );
    expect(afterWallets.find((w) => w.userId === USER_B)?.availableBalance).toBe('0.00');
  });

  it('two transfers add up exactly; a fractional amount is refused (MQ-07)', async () => {
    const r1 = await request(baseUrl)
      .post('/wallet/transfer')
      .set('Idempotency-Key', `drift-1-${Date.now()}`)
      .send({ email: 'b@example.com', amount: '1000', pin: '123456' });
    expect(r1.status).toBe(200);

    const r2 = await request(baseUrl)
      .post('/wallet/transfer')
      .set('Idempotency-Key', `drift-2-${Date.now()}`)
      .send({ email: 'b@example.com', amount: '2000', pin: '123456' });
    expect(r2.status).toBe(200);

    const bad = await request(baseUrl)
      .post('/wallet/transfer')
      .set('Idempotency-Key', `drift-3-${Date.now()}`)
      .send({ email: 'b@example.com', amount: '0.10', pin: '123456' });
    expect(bad.status).toBe(400);

    // MQ-06: 2500 is not a multiple of 1000
    const odd = await request(baseUrl)
      .post('/wallet/transfer')
      .set('Idempotency-Key', `drift-4-${Date.now()}`)
      .send({ email: 'b@example.com', amount: '2500', pin: '123456' });
    expect(odd.status).toBe(400);
    expect(odd.body.error.code).toBe('WALLET_TRANSFER_NOT_MULTIPLE');

    const wA = await ledger.getWalletOrFail(USER_A);
    const wB = await ledger.getWalletOrFail(USER_B);
    expect(wA.availableBalance).toBe('7000.00');
    expect(wB.availableBalance).toBe('3000.00');
    expect(wB.currency).toBe(WALLET_CURRENCY_PTS);
  });

  it('concurrent duplicate transfer with same Idempotency-Key executes only once', async () => {
    const key = `concurrent-${Date.now()}`;
    const payload = { email: 'b@example.com', amount: '2000.00', pin: '123456' };

    const [res1, res2] = await Promise.all([
      request(baseUrl).post('/wallet/transfer').set('Idempotency-Key', key).send(payload),
      request(baseUrl).post('/wallet/transfer').set('Idempotency-Key', key).send(payload),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(
      (statuses[0] === 200 && statuses[1] === 200) ||
        (statuses[0] === 200 && statuses[1] === 409),
    ).toBe(true);

    const wA = await ledger.getWalletOrFail(USER_A);
    const wB = await ledger.getWalletOrFail(USER_B);
    expect(wA.availableBalance).toBe('8000.00');
    expect(wB.availableBalance).toBe('2000.00');
  });
});
