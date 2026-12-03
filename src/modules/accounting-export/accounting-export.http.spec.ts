import 'reflect-metadata';
import * as http from 'http';
import { randomUUID } from 'crypto';
import { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { listenLoopback } from '../../common/testing/loopback';
import { ResponseInterceptor } from '../../common/interceptors/response.interceptor';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { RefundCases1724800000000 } from '../../database/migrations/1724800000000-RefundCases';
import { CommissionLedgerService } from '../commission/commission-ledger.service';
import { CommissionBaseOrder } from '../commission/entities/commission-base-order.entity';
import { CommissionLedger } from '../commission/entities/commission-ledger.entity';
import { Order } from '../orders/entities/order.entity';
import { OrderStatusHistory } from '../orders/entities/order-status-history.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { Shop } from '../shops/entities/shop.entity';
import { User } from '../users/entities/user.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { Wallet } from '../wallet/entities/wallet.entity';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { AccountingExportController } from './accounting-export.controller';
import { AccountingExportService } from './accounting-export.service';
import { InMemoryExportLimiter } from './export-limiter';

/**
 * C2 fix: the three CSV exports over HTTP with the REAL global ResponseInterceptor, controller, service, limiter and
 * Postgres. (The earlier specs called the service or the controller method, so they never saw the interceptor wrap
 * the StreamableFile into JSON and leak the export lease.) Lesson candidate: streaming routes need HTTP-level tests.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('accounting exports over HTTP (real interceptor, real DB)', () => {
  jest.setTimeout(180000);
  let ds: DataSource;
  let app: INestApplication;
  let baseUrl: string;
  let limiter: InMemoryExportLimiter;
  let exp: AccountingExportService;
  const audit = { info: jest.fn(), error: jest.fn(), warn: jest.fn() };
  const prevHold = process.env.COMMISSION_PAYOUT_HOLD;
  const range = '?from=2026-01-01&to=2026-12-31';
  const PATHS = [
    '/admin/accounting-export/refund-cases',
    '/admin/accounting-export/commission-ledger',
    '/admin/accounting-export/wallet-transactions',
  ];

  const mkOrder = async () => {
    const id = randomUUID();
    await ds.getRepository(Order).insert({
      regionCode: 'TW', id, code: `O${id.slice(0, 8)}`, buyerId: randomUUID(), shopId: randomUUID(), status: 'DELIVERED',
      subtotal: '1000.00', shippingFee: '0.00', total: '1000.00', paymentMethod: 'BANK_TRANSFER',
      shippingAddress: { fullName: 'x', phone: '1', line1: 'a', city: 'c' },
    } as never);
    return id;
  };
  const poll = async (cond: () => boolean) => {
    for (let i = 0; i < 300 && !cond(); i += 1) await new Promise((r) => setTimeout(r, 20));
  };
  /** raw bytes of a response: the BOM must be exactly EF BB BF */
  const get = (path: string) =>
    request(baseUrl)
      .get(`/api/x${path}${range}`.replace('/api/x', ''))
      .buffer(true)
      .parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => cb(null, Buffer.concat(parts)));
      });

  beforeAll(async () => {
    ds = await openScratchDb('t_acct_http', {
      entities: [CommissionBaseOrder, CommissionLedger, Order, OrderStatusHistory, RmaRequest, Wallet, WalletTransaction, User, Shop],
      synchronize: true,
    });
    const qr = ds.createQueryRunner();
    await new RefundCases1724800000000().up(qr);
    await qr.release();
    process.env.COMMISSION_PAYOUT_HOLD = 'false';
    const ledger = new CommissionLedgerService(
      ds.getRepository(CommissionLedger),
      new WalletLedgerService(ds.getRepository(Wallet), ds.getRepository(WalletTransaction)),
      { toUser: jest.fn(), toPayoutStaff: jest.fn() } as never,
      audit as never,
      { getLatestRates: async () => ({ rates: { TWD: 1, USD: 0.031 } }) } as never,
      { getPointUsdValue: async () => 0.99999 } as never,
    );
    const beneficiary = randomUUID();
    for (let i = 0; i < 40; i += 1) {
      const o = await mkOrder();
      await ledger.creditIdempotent({
        type: 'REFERRAL' as never, beneficiaryUserId: beneficiary, beneficiaryRank: 1, payoutAmount: 100, baseAmount: 1000,
        ratePercent: 10, idempotencyKey: `R:${o}`, sourceOrderId: o,
        // the first row carries the C4 mark
        ...(i === 0 ? { meta: { selfDealing: true, selfDealingKind: 'SUB_ACCOUNT_OWNER' } } : {}),
      });
      if (i === 0 || i === 1) {
        // the first (marked) and the second (unmarked) row are fully refunded: a REVERSAL row for each
        await ds.getRepository(RmaRequest).insert({
          id: randomUUID(), orderId: o, buyerId: randomUUID(), shopId: randomUUID(), status: 'COMPLETED', reason: 'r',
          bankInfo: { bankName: 'b', accountNumber: '1', accountName: 'a' }, refundAmount: '1000.00',
        } as never);
        await ledger.reconcileRefundForOrder(o);
      }
    }
    limiter = new InMemoryExportLimiter();
    exp = new AccountingExportService(ds, audit as never, { get: async () => null } as never, limiter);
    (exp as unknown as { pageSize: number }).pageSize = 5; // several pages, so a stream really streams
    const mod = await Test.createTestingModule({
      controllers: [AccountingExportController],
      providers: [
        { provide: AccountingExportService, useValue: exp },
        { provide: 'RegionsService', useValue: {} },
      ],
    })
      .useMocker((token) =>
        String(token).includes('RegionsService')
          ? { assertKnown: async (c: string) => ({ code: c }) }
          : String(token).includes('UsersService')
            ? { resolveStaffBoundShopId: async () => null } // N1: platform staff / admin: no shop limit
            : {},
      )
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: { switchToHttp: () => { getRequest: () => { user?: unknown } } }) => {
          ctx.switchToHttp().getRequest().user = { id: 'accountant-1', roles: ['ACCOUNTANT'] };
          return true;
        },
      })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = mod.createNestApplication();
    app.useGlobalInterceptors(new ResponseInterceptor(new Reflector(), { signPrivateUrlsIn: async (d: unknown) => d } as never));
    await app.init();
    baseUrl = await listenLoopback(app);
  });
  afterAll(async () => {
    await app.close();
    if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
    else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
    await dropScratchDb(ds, 't_acct_http');
  });

  it.each(PATHS)('%s: a real CSV (BOM, header, TOTAL line, headers), not a JSON envelope, and the lease is released', async (path) => {
    const res = await get(path);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="[a-z-]+_\d{4}-\d{2}-\d{2}(_\d{4}-\d{2}-\d{2})?\.csv"$/);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.body as Buffer;
    expect([...body.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = body.subarray(3).toString('utf8');
    expect(text.startsWith('{')).toBe(false);
    expect(text).not.toContain('"statusCode"');
    const lines = text.trimEnd().split('\r\n');
    expect(lines[0]).toMatch(/^[a-z_]+(,[a-z_]+)+$/);
    expect(lines[lines.length - 1]).toMatch(/^"?TOTAL/);
    await poll(() => limiter.size === 0);
    expect(limiter.size).toBe(0);
  });

  it('a second and third sequential download succeed (no 429 left behind by the first)', async () => {
    for (let i = 0; i < 3; i += 1) {
      for (const path of PATHS) expect((await get(path)).status).toBe(200);
    }
    await poll(() => limiter.size === 0);
    expect(limiter.size).toBe(0);
  });

  it('the lease is released when the client aborts mid-download, and the next download works', async () => {
    const port = Number(baseUrl.split(':').pop());
    await new Promise<void>((resolve) => {
      const req = http.get({ host: '127.0.0.1', port, path: `/admin/accounting-export/wallet-transactions${range}` }, (res) => {
        res.once('data', () => {
          req.destroy(); // gone after the first chunk
          resolve();
        });
      });
      req.on('error', () => undefined);
    });
    await poll(() => limiter.size === 0);
    expect(limiter.size).toBe(0);
    expect((await get('/admin/accounting-export/wallet-transactions')).status).toBe(200);
  });

  it('the new self_dealing column is reachable over HTTP: true only on the marked row, 40 credits in all', async () => {
    const res = await get('/admin/accounting-export/commission-ledger');
    const lines = (res.body as Buffer).subarray(3).toString('utf8').trimEnd().split('\r\n');
    const h = lines[0].split(',');
    expect(h.slice(h.indexOf('region'))).toEqual(['region', 'self_dealing', 'formula_twd', 'diff_twd', 'diff_points']);
    const rows = lines.slice(1).filter((l) => !l.startsWith('TOTAL') && !l.startsWith('"TOTAL')).map((l) => l.split(','));
    const col = (r: string[], n: string) => r[h.indexOf(n)];
    const credits = rows.filter((r) => col(r, 'movement') === 'CREDIT');
    const reversals = rows.filter((r) => col(r, 'movement') === 'REVERSAL');
    expect(credits).toHaveLength(40);
    expect(reversals).toHaveLength(2);
    expect(credits.filter((r) => col(r, 'self_dealing') === 'true')).toHaveLength(1);
    expect(credits.filter((r) => col(r, 'self_dealing') === '')).toHaveLength(39);
    // G01: a reversal row reads the mark from its ORIGINAL row (the reversal row itself carries none)
    const marked = credits.find((r) => col(r, 'self_dealing') === 'true')!;
    const markedReversal = reversals.find((r) => col(r, 'original_ledger_id') === col(marked, 'movement_id'))!;
    expect(col(markedReversal, 'self_dealing')).toBe('true');
    const plainReversal = reversals.find((r) => r !== markedReversal)!;
    expect(col(plainReversal, 'self_dealing')).toBe('');
  });
});
