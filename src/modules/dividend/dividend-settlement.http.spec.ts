import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_FILTER, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { IDEMPOTENT_KEY } from '../../common/decorators/idempotent.decorator';
import { PERMISSIONS_KEY } from '../../common/decorators/require-permissions.decorator';
import { Permission } from '../../common/constants/permissions';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { IdempotencyInterceptor } from '../../common/interceptors/idempotency.interceptor';
import { ResponseInterceptor } from '../../common/interceptors/response.interceptor';
import { IdempotencyKeyRequiredException } from '../../common/errors/domain.exceptions';
import { DividendSettlementKit, openDividendSettlementDb, Q3 } from '../../common/testing/dividend-settlement-kit';
import { listenLoopback } from '../../common/testing/loopback';
import { AccountingExportController } from '../accounting-export/accounting-export.controller';
import { AccountingExportService } from '../accounting-export/accounting-export.service';
import { InMemoryExportLimiter } from '../accounting-export/export-limiter';
import { AdminDividendSettlementController } from './admin-dividend-settlement.controller';
import { DividendCreditsController } from './dividend-credits.controller';
import { DividendSettlementQueryService } from './dividend-settlement-query.service';
import { DividendSettlementService } from './dividend-settlement.service';

/**
 * C5 HTTP surface with the REAL global ResponseInterceptor, the real exception filter and validation pipe, the real services and
 * Postgres (lesson: streaming routes and envelopes must be tested over HTTP, not at service level). Only the two guards are replaced
 * (who is calling is set by the x-test-user header; the permission table is covered by route-authz.spec).
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('dividend settlement routes over HTTP (real interceptor, real DB)', () => {
  jest.setTimeout(180000);
  let kit: DividendSettlementKit;
  let app: INestApplication;
  let baseUrl: string;
  let limiter: InMemoryExportLimiter;
  const ADMIN = { id: '00000000-0000-4000-8000-000000000900', email: 'root@example.com', roles: ['SUPER_ADMIN'] };
  const prevCap = process.env.ACCOUNTING_EXPORT_MAX_ROWS;

  const http = (as: number | 'admin' = 'admin') => ({
    get: (p: string) => request(baseUrl).get(p).set('x-test-user', String(as)),
    post: (p: string) => request(baseUrl).post(p).set('x-test-user', String(as)).set('Idempotency-Key', '11111111-1111-4111-8111-111111111111'),
  });
  const csv = (path: string) =>
    request(baseUrl)
      .get(path)
      .buffer(true)
      .parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => cb(null, Buffer.concat(parts)));
      });
  const poll = async (cond: () => boolean) => {
    for (let i = 0; i < 300 && !cond(); i += 1) await new Promise((r) => setTimeout(r, 20));
  };

  beforeAll(async () => {
    kit = await openDividendSettlementDb('t_c5_http');
    limiter = new InMemoryExportLimiter();
    const exp = new AccountingExportService(kit.ds, kit.audit, kit.settings, limiter);
    (exp as unknown as { pageSize: number }).pageSize = 3; // several pages, so a stream really streams
    const mod = await Test.createTestingModule({
      controllers: [AdminDividendSettlementController, DividendCreditsController, AccountingExportController],
      providers: [
        { provide: DividendSettlementService, useValue: kit.service },
        { provide: DividendSettlementQueryService, useValue: kit.queries },
        { provide: AccountingExportService, useValue: exp },
        { provide: APP_FILTER, useValue: new AllExceptionsFilter({ error: jest.fn(), warn: jest.fn(), info: jest.fn() } as never) },
      ],
    })
      .useMocker((token) => (String(token).includes('RegionsService') ? { assertKnown: async (c: string) => ({ code: c }) } : {}))
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: { switchToHttp: () => { getRequest: () => { user?: unknown; headers: Record<string, string> } } }) => {
          const req = ctx.switchToHttp().getRequest();
          const who = req.headers['x-test-user'];
          req.user = !who || who === 'admin' ? ADMIN : { id: `00000000-0000-4000-8000-${String(who).padStart(12, '0')}`, email: `u${who}@example.com`, roles: ['BUYER'] };
          return true;
        },
      })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalInterceptors(new ResponseInterceptor(new Reflector(), { signPrivateUrlsIn: async (d: unknown) => d } as never));
    await app.init();
    baseUrl = await listenLoopback(app);
  });
  afterAll(async () => {
    await app.close();
    if (prevCap === undefined) delete process.env.ACCOUNTING_EXPORT_MAX_ROWS;
    else process.env.ACCOUNTING_EXPORT_MAX_ROWS = prevCap;
    await kit.close();
  });
  beforeEach(async () => {
    await kit.cleanSlate();
    delete process.env.ACCOUNTING_EXPORT_MAX_ROWS;
  });

  async function world(slots: number[]) {
    await kit.mkOrder('1000000.00');
    for (let i = 0; i < slots.length; i += 1) await kit.addSlots(await kit.mkUser(10 + i), slots[i]);
    await kit.setSwitch(true);
  }

  describe('admin routes', () => {
    it('metadata: the run route is idempotent (the real interceptor refuses it without a key) and needs CONFIG_MLM; reads need VIEW_MLM_COMSN', () => {
      const proto = AdminDividendSettlementController.prototype as unknown as Record<string, () => void>;
      expect(Reflect.getMetadata(IDEMPOTENT_KEY, proto.run)).toBe(true);
      expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.run)).toEqual([Permission.CONFIG_MLM]);
      expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.list)).toEqual([Permission.VIEW_MLM_COMSN]);
      expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.detail)).toEqual([Permission.VIEW_MLM_COMSN]);
      const ic = new IdempotencyInterceptor(new Reflector(), {} as never);
      const ctx = {
        getHandler: () => proto.run,
        getClass: () => AdminDividendSettlementController,
        switchToHttp: () => ({ getRequest: () => ({ method: 'POST', originalUrl: '/x', headers: {}, user: { id: 'u1' }, body: {} }), getResponse: () => ({}) }),
      };
      expect(() => ic.intercept(ctx as never, { handle: jest.fn() } as never)).toThrow(IdempotencyKeyRequiredException);
    });

    it('run: switch OFF is a 409 DIVIDEND_AUTO_CREDIT_DISABLED and not one row is written', async () => {
      await world([5, 95]);
      await kit.setSwitch(false);
      const res = await http().post(`/admin/dividend/settlements/${Q3}/run`).send();
      expect(res.status).toBe(409);
      expect(res.body.data.code).toBe('DIVIDEND_AUTO_CREDIT_DISABLED');
      expect(await kit.count('dividend_settlements')).toBe(0);
      expect(await kit.count('wallet_transactions')).toBe(0);
    });

    it('run: not locked 409, bad quarter 400, ON runs it (200, envelope with the result), a second run says ALREADY_COMPLETED', async () => {
      await world([5, 95]);
      expect((await http().post('/admin/dividend/settlements/2026Q4/run').send()).body.data.code).toBe('DIVIDEND_QUARTER_NOT_LOCKED');
      expect((await http().post('/admin/dividend/settlements/2026Q9/run').send()).status).toBe(400);
      const ok = await http().post(`/admin/dividend/settlements/${Q3}/run`).send();
      expect(ok.status).toBe(200);
      expect(ok.body).toMatchObject({ statusCode: 200, message: 'Dividend settlement run', data: { quarter: Q3, outcome: 'COMPLETED', snapshotCreated: true, credited: 2, pending: 0, errors: 0 } });
      const again = await http().post(`/admin/dividend/settlements/${Q3}/run`).send();
      expect(again.body.data).toMatchObject({ outcome: 'ALREADY_COMPLETED', credited: 0 });
      expect(await kit.count('wallet_transactions')).toBe(2);
      expect(await kit.auditRows('admin.dividend.settlement.run', 2)).toBe(2); // the run and the no-op rerun of a COMPLETED quarter; the refused one is not written
      const [a] = await kit.ds.query(`SELECT actor_id, actor_email FROM audit_logs WHERE action = 'admin.dividend.settlement.run' ORDER BY ts LIMIT 1`);
      expect(a).toEqual({ actor_id: ADMIN.id, actor_email: ADMIN.email });
    });

    it('run: switch ON but the first quarter NOT SET is 409 DIVIDEND_AUTO_CREDIT_FROM_REQUIRED; a quarter before it is 409 DIVIDEND_QUARTER_BEFORE_START (details); nothing is written either way', async () => {
      await world([5, 95]);
      await kit.setFrom(null);
      const a = await http().post(`/admin/dividend/settlements/${Q3}/run`).send();
      expect([a.status, a.body.data.code]).toEqual([409, 'DIVIDEND_AUTO_CREDIT_FROM_REQUIRED']);
      await kit.setFrom(20264);
      const b = await http().post(`/admin/dividend/settlements/${Q3}/run`).send();
      expect([b.status, b.body.data.code]).toEqual([409, 'DIVIDEND_QUARTER_BEFORE_START']);
      expect(b.body.data.details).toEqual({ quarter: Q3, fromQuarter: '2026Q4' });
      expect(await kit.count('dividend_settlements')).toBe(0);
      expect(await kit.count('wallet_transactions')).toBe(0);
      await kit.setFrom(20263);
      expect((await http().post(`/admin/dividend/settlements/${Q3}/run`).send()).body.data.outcome).toBe('COMPLETED');
    });

    it('list: meta.autoCredit shows the switch, the first quarter (key and code) and whether anything can be settled', async () => {
      await kit.setFrom(null);
      const off = await http().get('/admin/dividend/settlements');
      expect(off.body.meta.autoCredit).toEqual({ enabled: false, fromQuarter: null, fromQuarterCode: null, armed: false });
      await kit.setSwitch(true);
      expect((await http().get('/admin/dividend/settlements')).body.meta.autoCredit).toEqual({ enabled: true, fromQuarter: null, fromQuarterCode: null, armed: false });
      await kit.setFrom(20264);
      const on = await http().get('/admin/dividend/settlements');
      expect(on.body.meta).toMatchObject({ page: 1, total: 0, autoCredit: { enabled: true, fromQuarter: '2026Q4', fromQuarterCode: 20264, armed: true } });
      expect(on.body.data).toEqual([]);
    });

    it('run on a FAILED settlement is a 409 DIVIDEND_SETTLEMENT_FAILED', async () => {
      await world([5, 95]);
      const real = await kit.report.report(Q3);
      jest.spyOn(kit.report, 'report').mockResolvedValue({ ...real, remainder: { ...real.remainder, cents: real.remainder.cents + 1 } } as never);
      await kit.service.runQuarter(Q3);
      jest.restoreAllMocks();
      const res = await http().post(`/admin/dividend/settlements/${Q3}/run`).send();
      expect(res.status).toBe(409);
      expect(res.body.data.code).toBe('DIVIDEND_SETTLEMENT_FAILED');
    });

    it('list: newest quarter first, paginated, money as cents text + decimal text, counts per status; empty list is a 200 with total 0', async () => {
      const empty = await http().get('/admin/dividend/settlements');
      expect(empty.status).toBe(200);
      expect(empty.body).toMatchObject({ data: [], meta: { page: 1, pageSize: expect.any(Number), total: 0, totalPages: 0 } });
      await kit.addSlots(await kit.mkUser(10), 4, '2026Q1');
      await kit.mkOrder('1000.00', { eligibleAt: '2026-02-10T04:00:00.000Z' });
      await kit.mkOrder('3000.00');
      await kit.setSwitch(true);
      await kit.service.runAll();
      const res = await http().get('/admin/dividend/settlements?page=1&pageSize=2');
      expect(res.body.meta).toMatchObject({ page: 1, pageSize: 2, total: 3, totalPages: 2 });
      expect(res.body.data.map((s: { quarter: string }) => s.quarter)).toEqual(['2026Q3', '2026Q2']);
      expect(res.body.data[0]).toMatchObject({
        quarter: '2026Q3',
        status: 'COMPLETED',
        pool: { cents: '30000', amount: '300.00' },
        remainder: { cents: '0', amount: '0.00' },
        paidTotal: { cents: '30000', amount: '300.00' },
        companyRetained: { cents: '0', amount: '0.00' },
        counts: { pending: 0, credited: 1, skippedZero: 0, skippedNoWallet: 0 },
        fxRateTwdUsd: 0.0312,
        taxBps: 0,
      });
      expect(res.body.data[0].reportHash).toMatch(/^[0-9a-f]{64}$/);
      const p2 = await http().get('/admin/dividend/settlements?page=2&pageSize=2');
      expect(p2.body.data.map((s: { quarter: string }) => s.quarter)).toEqual(['2026Q1']);
      expect((await http().get('/admin/dividend/settlements?page=0')).status).toBe(400);
      expect((await http().get('/admin/dividend/settlements?bogus=1')).status).toBe(400);
    });

    it('detail: settlement + items (account, slots, TWD, points, status, wallet tx), pagination meta, status filter; unknown 404; bad quarter or filter 400', async () => {
      await world([1, 2, 3, 4]);
      await kit.mkUser(50, 'DELETED');
      await kit.addSlots(kit.U(50), 10);
      await kit.service.runQuarter(Q3);
      const res = await http().get(`/admin/dividend/settlements/${Q3}?pageSize=3`);
      expect(res.status).toBe(200);
      expect(res.body.meta).toMatchObject({ page: 1, pageSize: 3, total: 5, totalPages: 2 });
      expect(res.body.data.settlement).toMatchObject({ quarter: Q3, status: 'COMPLETED', itemCount: 5, totalSlots: 20 });
      expect(res.body.data.items).toHaveLength(3);
      expect(res.body.data.items[0]).toMatchObject({ userId: kit.U(50), email: 'u50@example.com', slots: 10, status: 'SKIPPED_NO_WALLET', walletTxId: null, meta: { reason: 'DELETED' } });
      const credited = await http().get(`/admin/dividend/settlements/${Q3}?status=CREDITED&pageSize=50`);
      expect(credited.body.meta.total).toBe(4);
      expect(credited.body.data.items.every((i: { status: string; walletTxId: string | null }) => i.status === 'CREDITED' && i.walletTxId)).toBe(true);
      expect(credited.body.data.items[0].amountTwd).toEqual({ cents: expect.stringMatching(/^\d+$/), amount: expect.stringMatching(/^\d+\.\d{2}$/) });
      expect((await http().get('/admin/dividend/settlements/2026Q1')).body.data.code).toBe('DIVIDEND_SETTLEMENT_NOT_FOUND');
      expect((await http().get('/admin/dividend/settlements/2026Q1')).status).toBe(404);
      expect((await http().get('/admin/dividend/settlements/bogus')).status).toBe(400);
      expect((await http().get(`/admin/dividend/settlements/${Q3}?status=NOPE`)).status).toBe(400);
    });
  });

  describe('owner routes (IDOR)', () => {
    it('GET /dividend/credits shows only my lines, paginated, with the quarter filter; nobody can ask for another account', async () => {
      await world([5, 95]);
      await kit.addSlots(kit.U(10), 7, '2026Q2');
      await kit.mkOrder('1000.00', { eligibleAt: '2026-05-10T04:00:00.000Z' });
      await kit.service.runAll();
      const mine = await http(10).get('/dividend/credits');
      expect(mine.status).toBe(200);
      expect(mine.body.meta).toMatchObject({ total: 2, page: 1 });
      expect(mine.body.data.map((i: { quarter: string }) => i.quarter)).toEqual(['2026Q3', '2026Q2']);
      expect(mine.body.data[0]).toMatchObject({
        quarter: Q3,
        slots: 5,
        amountTwd: { cents: '500000', amount: '5000.00' },
        points: '156.00',
        status: 'CREDITED',
        settlementStatus: 'COMPLETED',
      });
      expect(mine.body.data[0].walletTxId).toMatch(/^[0-9a-f-]{36}$/);
      expect(mine.body.data[0]).not.toHaveProperty('userId'); // nothing about other accounts, not even my own id echoed
      const other = await http(11).get('/dividend/credits');
      expect(other.body.meta.total).toBe(1);
      expect(other.body.data[0].slots).toBe(95);
      expect((await http(77).get('/dividend/credits')).body).toMatchObject({ data: [], meta: { total: 0 } });
      expect((await http(10).get(`/dividend/credits?quarter=${Q3}`)).body.data).toHaveLength(1);
      expect((await http(10).get('/dividend/credits?quarter=2026Q9')).status).toBe(400);
      for (const q of ['userId=' + kit.U(11), 'accountId=' + kit.U(11)]) expect((await http(10).get(`/dividend/credits?${q}`)).status).toBe(400);
      expect((await http(10).get('/dividend/credits?pageSize=1&page=2')).body.data.map((i: { quarter: string }) => i.quarter)).toEqual(['2026Q2']);
    });

    it('GET /dividend/credits/:id: mine = 200, somebody else\'s id = 404 exactly like an unknown id, a non-uuid = 400', async () => {
      await world([5, 95]);
      await kit.service.runQuarter(Q3);
      const [m] = await kit.ds.query(`SELECT id FROM dividend_settlement_items WHERE user_id = $1`, [kit.U(10)]);
      const ok = await http(10).get(`/dividend/credits/${m.id}`);
      expect(ok.status).toBe(200);
      expect(ok.body.data).toMatchObject({ id: m.id, slots: 5, status: 'CREDITED' });
      const stolen = await http(11).get(`/dividend/credits/${m.id}`);
      const unknown = await http(11).get('/dividend/credits/00000000-0000-4000-8000-00000000dead');
      expect([stolen.status, unknown.status]).toEqual([404, 404]);
      expect(stolen.body.data).toEqual(unknown.body.data);
      expect(stolen.body.data.code).toBe('DIVIDEND_CREDIT_NOT_FOUND');
      expect((await http(10).get('/dividend/credits/not-a-uuid')).status).toBe(400);
    });

    it('permission: owner routes need VIEW_WALLET only', () => {
      const proto = DividendCreditsController.prototype as unknown as Record<string, () => void>;
      expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.mine)).toEqual([Permission.VIEW_WALLET]);
      expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.one)).toEqual([Permission.VIEW_WALLET]);
    });
  });

  describe('export dividend-settlements (real CSV, not a JSON envelope)', () => {
    it('streams BOM + header + one row per item + TOTAL lines, equal to the database and to the wallet transactions (INV-D8); the lease is released', async () => {
      await world([1, 2, 3, 4, 5, 6, 7]);
      await kit.ds.query(`UPDATE users SET full_name = '=HYPERLINK("x")' WHERE id = $1`, [kit.U(10)]);
      await kit.addSlots(kit.U(10), 2, '2026Q2');
      await kit.mkOrder('5000.00', { eligibleAt: '2026-05-10T04:00:00.000Z' });
      await kit.service.runAll(); // 2026Q2 and 2026Q3: the quarter filter must keep Q2 out
      const res = await csv(`/admin/accounting-export/dividend-settlements?quarter=${Q3}`);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(res.headers['content-disposition']).toBe(`attachment; filename="dividend-settlements_${Q3}.csv"`);
      expect(res.headers['cache-control']).toBe('no-store');
      const body = res.body as Buffer;
      expect([...body.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      const text = body.subarray(3).toString('utf8');
      expect(text.startsWith('{')).toBe(false);
      const lines = text.trimEnd().split('\r\n');
      const h = lines[0].split(',');
      expect(h).toEqual(['quarter', 'user_id', 'user_name', 'user_email', 'slots', 'amount_twd', 'points', 'wallet_tx_id', 'status', 'credited_taipei', 'credited_utc']);
      const rows = lines.slice(1).filter((l) => !l.startsWith('TOTAL') && !l.startsWith('"TOTAL')).map((l) => l.split(','));
      expect(rows).toHaveLength(7);
      const db = await kit.ds.query(
        `SELECT i.user_id, i.slots, i.amount_twd_cents::text AS c, i.points::text AS p, i.wallet_tx_id, i.status FROM dividend_settlement_items i WHERE quarter = $1 ORDER BY i.id`,
        [Q3],
      );
      const byUser = new Map(rows.map((r) => [r[h.indexOf('user_id')], r]));
      for (const d of db) {
        const r = byUser.get(d.user_id)!;
        expect(r[h.indexOf('slots')]).toBe(String(d.slots));
        expect(r[h.indexOf('amount_twd')]).toBe(`${BigInt(d.c) / 100n}.${String(BigInt(d.c) % 100n).padStart(2, '0')}`.replace(/\.00$/, ''));
        expect(r[h.indexOf('points')]).toBe(d.p.replace(/\.00$/, ''));
        expect(r[h.indexOf('wallet_tx_id')]).toBe(d.wallet_tx_id);
        expect(r[h.indexOf('status')]).toBe('CREDITED');
      }
      // formula injection: a name that starts with = is neutralised
      expect(text).toContain(`"'=HYPERLINK`);
      expect(text).not.toMatch(/,=HYPERLINK/);
      const totals = lines.filter((l) => l.startsWith('TOTAL') || l.startsWith('"TOTAL'));
      const credited = totals.find((l) => l.includes('TOTAL CREDITED'))!.split(',');
      const [sums] = await kit.ds.query(
        `SELECT SUM(i.amount_twd_cents)::text AS c, SUM(i.points)::text AS p,
                (SELECT SUM(t.amount)::text FROM wallet_transactions t JOIN dividend_settlement_items x ON x.id = t.ref_id AND t.ref_type = 'dividend_settlement_item' WHERE t.reason = 'DIVIDEND' AND x.quarter = $1) AS tx
           FROM dividend_settlement_items i WHERE i.status = 'CREDITED' AND i.quarter = $1`,
        [Q3],
      );
      expect(credited[h.indexOf('points')]).toBe(sums.p.replace(/\.00$/, ''));
      expect(sums.p).toBe(sums.tx);
      expect(credited[h.indexOf('amount_twd')]).toBe(`${BigInt(sums.c) / 100n}.${String(BigInt(sums.c) % 100n).padStart(2, '0')}`.replace(/\.00$/, ''));
      expect(totals.some((l) => l.startsWith('TOTAL POOL settlements=1') && l.includes('100000'))).toBe(true);
      expect(totals.some((l) => l.startsWith('TOTAL REMAINDER settlements=1'))).toBe(true);
      await poll(() => limiter.size === 0);
      expect(limiter.size).toBe(0);
    });

    it('with no quarter it exports all of them; a second and third download work; the summary twin returns the same counts as JSON', async () => {
      await kit.addSlots(await kit.mkUser(10), 4, '2026Q1');
      await kit.mkOrder('1000.00', { eligibleAt: '2026-02-10T04:00:00.000Z' });
      await kit.mkOrder('3000.00');
      await kit.setSwitch(true);
      await kit.service.runAll();
      for (let i = 0; i < 3; i += 1) {
        const res = await csv('/admin/accounting-export/dividend-settlements');
        expect(res.status).toBe(200);
        const lines = (res.body as Buffer).subarray(3).toString('utf8').trimEnd().split('\r\n');
        expect(lines.filter((l) => /^2026Q\d,/.test(l))).toHaveLength(3);
      }
      const sum = await http().get('/admin/accounting-export/dividend-settlements/summary');
      expect(sum.status).toBe(200);
      expect(sum.body.data).toMatchObject({
        rowCount: 3,
        unit: 'TWD',
        settlements: 3,
        // Q2 had no sales: the slot holder's share of a 0 pool is a SKIPPED_ZERO line
        itemsTotalTwd: '400.00',
        poolTwd: '400.00',
        remainderTwd: '0.00',
        groups: [
          { status: 'CREDITED', rows: 2, amountTwd: '400.00', points: expect.stringMatching(/^\d+\.\d{2}$/) },
          { status: 'SKIPPED_ZERO', rows: 1, amountTwd: '0.00', points: '0.00' },
        ],
      });
      await poll(() => limiter.size === 0);
      expect(limiter.size).toBe(0);
    });

    it('a bad quarter is a 400 and over-cap is a 422 before any byte is sent (both on the file and nothing leaks a lease)', async () => {
      await world([1, 2, 3]);
      await kit.service.runQuarter(Q3);
      expect((await csv('/admin/accounting-export/dividend-settlements?quarter=2026Q9')).status).toBe(400);
      expect((await csv('/admin/accounting-export/dividend-settlements?x=1')).status).toBe(400);
      process.env.ACCOUNTING_EXPORT_MAX_ROWS = '2';
      const res = await csv('/admin/accounting-export/dividend-settlements');
      expect(res.status).toBe(422);
      expect(JSON.parse((res.body as Buffer).toString('utf8')).data.code).toBe('EXPORT_TOO_MANY_ROWS');
      await poll(() => limiter.size === 0);
      expect(limiter.size).toBe(0);
    });

    it('an empty export (nothing settled yet) is a header plus the zero TOTAL lines, not an error', async () => {
      const res = await csv('/admin/accounting-export/dividend-settlements');
      expect(res.status).toBe(200);
      const lines = (res.body as Buffer).subarray(3).toString('utf8').trimEnd().split('\r\n');
      expect(lines[0].startsWith('quarter,')).toBe(true);
      expect(lines.slice(1).every((l) => /^"?TOTAL/.test(l))).toBe(true);
      expect(lines.some((l) => l.startsWith('TOTAL ITEMS rows=0'))).toBe(true);
    });
  });
});
