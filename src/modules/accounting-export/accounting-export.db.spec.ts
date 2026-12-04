import 'reflect-metadata';
import { InMemoryExportLimiter } from './export-limiter';
import { DataSource } from 'typeorm';
import { PaymentMethod } from '../../common/constants/payment-method';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { RefundCases1724800000000 } from '../../database/migrations/1724800000000-RefundCases';
import { CommissionLedger } from '../commission/entities/commission-ledger.entity';
import { Order } from '../orders/entities/order.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { RefundCaseEvent } from '../orders/refund-cases/entities/refund-case-event.entity';
import { RefundCase } from '../orders/refund-cases/entities/refund-case.entity';
import { parseRefundCaseFilter } from '../orders/refund-cases/refund-case-query';
import { RefundCaseRecorder } from '../orders/refund-cases/refund-case.recorder';
import { RefundCaseStatus as S } from '../orders/refund-cases/refund-case.constants';
import { RefundCasesService } from '../orders/refund-cases/refund-cases.service';
import { Shop } from '../shops/entities/shop.entity';
import { User } from '../users/entities/user.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { UserRole } from '../../common/constants/user-role';
import {
  AccountingExportService,
  ExportPlan,
  parseRange,
} from './accounting-export.service';
import { ExportAbortedError } from './accounting-export.service';

/** Minimal RFC 4180 reader: BOM stripped, quoted cells, CRLF rows. */
function parseCsv(text: string): string[][] {
  expect(text.startsWith('﻿')).toBe(true);
  const src = text.slice(1);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (q) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && src[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else cell += ch;
  }
  expect(row.length + cell.length).toBe(0); // the file ends with CRLF
  return rows;
}

/** mulberry32: a seeded PRNG so the property test is deterministic */
function prng(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('accounting exports (C2-4, real DB)', () => {
  jest.setTimeout(180000);
  let ds: DataSource;
  let svc: AccountingExportService;
  let limiter: InMemoryExportLimiter;
  let recorder: RefundCaseRecorder;
  let cases: RefundCasesService;
  const audit = { info: jest.fn(), error: jest.fn(), warn: jest.fn() };
  const notify = {
    toShopOwner: jest.fn(),
    toUser: jest.fn(),
    dispatch: jest.fn(),
  };
  const NOW = new Date('2026-11-20T04:00:00.000Z');
  const U = (n: number) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const ACC = { id: U(7) } as AuthUser;
  const BUYER = U(1);
  const OWNER = U(2);
  const SHOP = U(3);
  let seq = 0;

  beforeAll(async () => {
    ds = await openScratchDb('t_acct_export', {
      entities: [
        User,
        Shop,
        Order,
        RmaRequest,
        RefundCase,
        RefundCaseEvent,
        CommissionLedger,
        WalletTransaction,
      ],
      synchronize: true,
    });
    const qr = ds.createQueryRunner();
    await qr.query('DROP TABLE IF EXISTS "refund_case_events"');
    await qr.query('DROP TABLE IF EXISTS "refund_cases"');
    await new RefundCases1724800000000().up(qr);
    await qr.release();
    // hostile names: every text column that carries user input must come out neutralised
    await ds.query(
      `INSERT INTO users (id, email, password_hash, full_name, roles) VALUES
      ($1,'=cmd@evil.example','x','=HYPERLINK("http://evil","x")','BUYER'),
      ($2,'owner@example.com','x','+1+1','SELLER'),
      ($3,'staff@example.com','x','Staff, "Quoted"','ADMIN')`,
      [BUYER, OWNER, U(7)],
    );
    await ds.query(
      `INSERT INTO shops (id, owner_id, name, tax_id, country_code, document_url) VALUES ($1,$2,'@SUM(A1)','44444444','TW','u')`,
      [SHOP, OWNER],
    );
    recorder = new RefundCaseRecorder(audit as never, notify as never);
    recorder.now = () => NOW;
    limiter = new InMemoryExportLimiter();
    svc = new AccountingExportService(
      ds,
      audit as never,
      { get: async () => null } as never,
      limiter,
    );
    svc.now = () => NOW;
    cases = new RefundCasesService(
      ds,
      recorder,
      { staffShopLimit: async () => null } as never, // N1: platform staff / admin: no shop limit
      { get: async () => null } as never,
    );
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_acct_export');
  });
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.ACCOUNTING_EXPORT_MAX_ROWS;
    svc.pageSize = 7;
  });

  async function run(plan: ExportPlan) {
    const { filename, chunks } = await svc.open(plan, ACC);
    const parts: string[] = [];
    for await (const c of chunks) parts.push(c);
    return { filename, parts, rows: parseCsv(parts.join('')) };
  }
  const col = (rows: string[][], name: string) =>
    rows.slice(1).map((r) => r[rows[0].indexOf(name)]);
  const dataRows = (rows: string[][]) =>
    rows.slice(1).filter((r) => !r[0].startsWith('TOTAL'));
  const totalRows = (rows: string[][]) =>
    rows.slice(1).filter((r) => r[0].startsWith('TOTAL'));
  const cents = (s: string): bigint => {
    const [w, f = ''] = s.replace('-', '').split('.'); // MQ-07: whole values are written without ".00"
    const c = BigInt(w || '0') * 100n + BigInt(f.padEnd(2, '0'));
    return s.startsWith('-') ? -c : c;
  };

  // ───────────────────────── refund cases ─────────────────────────
  describe('refund cases', () => {
    const cancelled = async (
      total: string,
      opts: { buyer?: string; note?: string } = {},
    ) => {
      seq += 1;
      const id = U(2000 + seq);
      await ds.getRepository(Order).insert({
        regionCode: 'TW',
        id,
        code: `AX${seq}`,
        buyerId: opts.buyer ?? BUYER,
        shopId: SHOP,
        status: 'CANCELLED',
        subtotal: total,
        shippingFee: '0.00',
        total,
        currency: 'TWD',
        paymentMethod: PaymentMethod.OFF_PLATFORM,
        shippingAddress: { fullName: 'a' },
      } as never);
      const order = await ds.getRepository(Order).findOneByOrFail({ id });
      const ch = await ds.transaction((m) =>
        recorder.ensureForCancel(m, order, U(4000 + seq), U(7)),
      );
      return ch[0].caseId;
    };

    it('flattens every event, neutralises hostile text, ends with TOTAL lines, and its totals equal the DB aggregates and the list summary', async () => {
      const a = await cancelled('100.50');
      const b = await cancelled('200.00');
      await cancelled('0.99');
      const seller = {
        id: OWNER,
        roles: [UserRole.SELLER],
      } as unknown as AuthUser;
      const buyer = {
        id: BUYER,
        roles: [UserRole.BUYER],
      } as unknown as AuthUser;
      const admin = {
        id: U(7),
        roles: [UserRole.ADMIN],
      } as unknown as AuthUser;
      await cases.markPaid(seller, a, {
        note: '=1+1 note, with comma',
        reference: '-1+1',
      });
      await cases.confirm(buyer, a, { note: '@x' });
      await cases.markPaid(seller, b, {});
      await cases.dispute(buyer, b, { note: '+ not "received"\nsecond line' });
      await cases.override(admin, b, { toStatus: S.CLOSED, reason: '\t=cmd' });

      const filter = parseRefundCaseFilter({ buyerId: BUYER });
      const plan = await svc.refundCasesPlan(filter);
      const { filename, parts, rows } = await run(plan);
      expect(filename).toMatch(/^refund-cases_\d{4}-\d{2}-\d{2}\.csv$/);
      expect(parts.length).toBeGreaterThan(1); // header, pages, totals: not one giant string
      const header = rows[0];
      expect(header.slice(0, 5)).toEqual([
        'case_id',
        'order_code',
        'source',
        'source_ref',
        'status_now',
      ]);
      expect(new Set(header).size).toBe(header.length);

      const data = dataRows(rows);
      const events = Number(
        (
          await ds.query(
            'SELECT count(*)::int AS n FROM refund_case_events e JOIN refund_cases c ON c.id = e.case_id WHERE c.buyer_id = $1',
            [BUYER],
          )
        )[0].n,
      );
      expect(data).toHaveLength(events);
      expect(events).toBe(4 + 4 + 1); // a: CREATED,MARK,CONFIRM,CLOSE | b: CREATED,MARK,DISPUTE,OVERRIDE | c: CREATED
      // stable order: case opened, then case id, then event seq
      const seqs = data.map(
        (r) =>
          [
            r[header.indexOf('case_id')],
            Number(r[header.indexOf('event_seq')]),
          ] as const,
      );
      for (let i = 1; i < seqs.length; i += 1)
        if (seqs[i][0] === seqs[i - 1][0])
          expect(seqs[i][1]).toBe(seqs[i - 1][1] + 1);

      // timestamps: ISO 8601, Taipei offset and UTC
      expect(
        col(rows, 'event_at_taipei')
          .slice(0, data.length)
          .every((v) => /^\d{4}-\d\d-\d\dT[\d:.]+\+08:00$/.test(v)),
      ).toBe(true);
      expect(
        col(rows, 'event_at_utc')
          .slice(0, data.length)
          .every((v) => /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v)),
      ).toBe(true);

      // INV-R6: no text cell starts with a formula character (numeric columns are plain numbers)
      const numeric = new Set([
        'event_seq',
        'amount',
        'amount_counted',
        'display_amount',
        'fx_rate',
      ]);
      for (const r of data) {
        r.forEach((cell, i) => {
          if (!numeric.has(header[i]))
            expect({ col: header[i], cell }).not.toEqual({
              col: header[i],
              cell: expect.stringMatching(/^\s*[=+\-@]|^[\t\r]/),
            });
        });
      }
      const hostile = data
        .flatMap((r) => r)
        .filter((c) => /HYPERLINK|^'?\+1\+1|SUM\(A1\)|cmd/.test(c));
      expect(hostile.length).toBeGreaterThan(0);
      for (const c of hostile)
        expect(c.startsWith("'") || !/^\s*[=+\-@]/.test(c)).toBe(true);
      expect(data.some((r) => r.includes("'=1+1 note, with comma"))).toBe(true); // quoted AND neutralised
      expect(
        data.some((r) => r.includes('\'+ not "received"\nsecond line')),
      ).toBe(true);

      // INV-R5: amount_counted adds up to the DB aggregate, to the summary and to the list summary
      const counted = data.reduce(
        (acc, r) => acc + cents(r[header.indexOf('amount_counted')]),
        0n,
      );
      const db = BigInt(
        (
          await ds.query(
            `SELECT COALESCE(SUM(amount_cents),0)::text AS s FROM refund_cases WHERE buyer_id = $1`,
            [BUYER],
          )
        )[0].s,
      );
      expect(counted).toBe(db);
      const summary = await svc.summary(plan);
      expect(summary.rowCount).toBe(data.length);
      expect(
        (summary as unknown as { amounts: Array<{ total: string }> }).amounts[0]
          .total,
      ).toBe(`${db / 100n}.${String(db % 100n).padStart(2, '0')}`);
      const listSummary = (await cases.summary(filter, [UserRole.ADMIN], 'spec-actor')).data;
      expect(listSummary.amounts[0].total).toBe(
        (summary as unknown as { amounts: Array<{ total: string }> }).amounts[0]
          .total,
      );
      expect(listSummary.counts.total).toBe(
        (summary as unknown as { caseCount: number }).caseCount,
      );
      // the TOTAL line carries the same sum
      const tot = totalRows(rows);
      expect(tot[0][0]).toBe(`TOTAL cases=3 events=${data.length}`);
      expect(cents(tot[0][header.indexOf('amount_counted')])).toBe(db);
    });

    it('INV-R5 property: for random populations the export sum, the summary and the SQL aggregate agree, and the filters narrow all three alike', async () => {
      for (const seed of [11, 22, 33]) {
        const rnd = prng(seed);
        const buyer = U(5000 + seed);
        await ds.query(
          `INSERT INTO users (id, email, password_hash, full_name, roles) VALUES ($1,$2,'x','Prop','BUYER')`,
          [buyer, `p${seed}@example.com`],
        );
        const n = 3 + Math.floor(rnd() * 6);
        let oracle = 0n;
        const wanted: bigint[] = [];
        for (let i = 0; i < n; i += 1) {
          const c = BigInt(1 + Math.floor(rnd() * 999_999)); // up to 9999.99
          const total = `${c / 100n}.${String(c % 100n).padStart(2, '0')}`;
          const id = await cancelled(total, { buyer });
          oracle += c;
          wanted.push(c);
          if (rnd() < 0.5) {
            await cases.markPaid(
              { id: OWNER, roles: [UserRole.SELLER] } as unknown as AuthUser,
              id,
              {},
            );
          }
        }
        for (const extra of [{}, { minAmount: '1000' }, { status: 'OPEN' }]) {
          const filter = parseRefundCaseFilter({ buyerId: buyer, ...extra });
          const plan = await svc.refundCasesPlan(filter);
          const { rows } = await run(plan);
          const header = rows[0];
          const data = dataRows(rows);
          const counted = data.reduce(
            (acc, r) => acc + cents(r[header.indexOf('amount_counted')]),
            0n,
          );
          const w = parseRefundCaseFilter({ buyerId: buyer, ...extra });
          const sqlSum = (await cases.summary(w, [UserRole.ADMIN], 'spec-actor')).data.amounts.reduce(
            (a, x) => a + cents(x.total),
            0n,
          );
          const independent = wanted
            .filter((c) =>
              (extra as { minAmount?: string }).minAmount ? c >= 100000n : true,
            )
            .reduce((a, c) => a + c, 0n);
          if (!('status' in extra)) expect(counted).toBe(independent);
          expect(counted).toBe(sqlSum);
          expect((await svc.summary(plan)).rowCount).toBe(data.length);
        }
        const all = await run(
          await svc.refundCasesPlan(parseRefundCaseFilter({ buyerId: buyer })),
        );
        expect(
          dataRows(all.rows).reduce(
            (a, r) => a + cents(r[all.rows[0].indexOf('amount_counted')]),
            0n,
          ),
        ).toBe(oracle);
      }
    });

    it('rejects an oversize export with 422 before any byte, and audits request and completion with filters and row count', async () => {
      const mine = U(6001);
      await ds.query(
        `INSERT INTO users (id, email, password_hash, full_name, roles) VALUES ($1,'cap@example.com','x','Cap','BUYER')`,
        [mine],
      );
      for (const total of ['1.00', '2.00', '3.00']) {
        await cancelled(total, { buyer: mine });
      }
      process.env.ACCOUNTING_EXPORT_MAX_ROWS = '2';
      const plan = await svc.refundCasesPlan(
        parseRefundCaseFilter({ buyerId: mine }),
      );
      await expect(svc.open(plan, ACC)).rejects.toMatchObject({ status: 422 });
      expect(audit.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'admin.export.refund_cases',
          outcome: 'denied',
          actorId: ACC.id,
        }),
      );
      delete process.env.ACCOUNTING_EXPORT_MAX_ROWS;
      jest.clearAllMocks();
      const { rows } = await run(plan);
      const calls = audit.info.mock.calls.map(
        (c) =>
          c[0] as {
            action: string;
            actorId: string;
            meta: { rowCount: number; filters: Record<string, unknown> };
          },
      );
      expect(calls.map((c) => c.action)).toEqual([
        'admin.export.refund_cases',
        'admin.export.refund_cases.completed',
      ]);
      expect(calls[0]).toMatchObject({
        actorId: ACC.id,
        meta: { rowCount: dataRows(rows).length, filters: { buyerId: mine } },
      });
      expect(calls[1].meta.rowCount).toBe(dataRows(rows).length);
    });

    it('works on an empty selection: header and an empty TOTAL line', async () => {
      const { rows } = await run(
        await svc.refundCasesPlan(parseRefundCaseFilter({ orderCode: 'NOPE' })),
      );
      expect(rows).toHaveLength(2);
      expect(rows[1][0]).toBe('TOTAL cases=0 events=0');
    });
  });

  // ───────────────────────── commission ledger ─────────────────────────
  describe('commission ledger movements', () => {
    const RANGE = parseRange('2026-10-01', '2026-10-31');
    const at = (day: number) =>
      new Date(`2026-10-${String(day).padStart(2, '0')}T05:00:00.000Z`);
    let k = 0;
    async function ledger(o: {
      day?: number;
      type?: string;
      status: string;
      payout: string;
      meta?: Record<string, unknown>;
      credited?: boolean;
      wallet?: boolean;
      order?: string | null;
      beneficiary?: string;
      createdAt?: Date;
      creditedAt?: Date;
    }) {
      k += 1;
      await ds.query(
        `INSERT INTO commission_ledger (type, beneficiary_user_id, beneficiary_rank, source_order_id, period_year_month, base_amount, rate_percent, payout_amount,
           status, wallet_tx_id, idempotency_key, meta, created_at, credited_at)
         VALUES ($1,$2,1,$3,'2026-10','1000.00','5.0000',$4,$5,$6,$7,$8,$9,$10)`,
        [
          o.type ?? 'REFERRAL',
          o.beneficiary ?? OWNER,
          o.order ?? null,
          o.payout,
          o.status,
          o.wallet ? U(90000 + k) : null,
          `K${seed0}-${k}`,
          o.meta ? JSON.stringify(o.meta) : null,
          o.createdAt ?? at(o.day ?? 5),
          o.creditedAt ?? (o.credited ? at(o.day ?? 5) : null),
        ],
      );
    }
    const seed0 = Math.floor(Math.random() * 1e9);

    it('classifies credit / reversal / pending / void, never double counts a partial reversal, and reconciles to the DB', async () => {
      await ledger({
        status: 'CREDITED',
        payout: '100.00',
        meta: { points: 3.5 },
        credited: true,
        wallet: true,
      });
      // partially refunded: the original row is reduced IN PLACE (60.00 left of 100.00) and a reverse row records the 40.00
      await ledger({
        status: 'CREDITED',
        payout: '60.00',
        meta: { points: 3.5, refund: { grossTwdCents: 10000 } },
        credited: true,
        wallet: true,
      });
      await ledger({
        status: 'VOID',
        payout: '40.00',
        meta: {
          reversal: true,
          points: 1.4,
          originalLedgerId: U(1),
          voidReason: 'order_partially_refunded',
        },
        wallet: true,
      });
      await ledger({
        status: 'PENDING',
        payout: '50.00',
        meta: { points: 1.75 },
      });
      await ledger({ status: 'VOID', payout: '0.00' });
      // outside the range
      await ledger({
        status: 'CREDITED',
        payout: '999.00',
        meta: { points: 9 },
        credited: true,
        wallet: true,
        day: 31,
      }); // 31 Oct 05:00Z is inside (Taipei 13:00)
      const plan = svc.commissionLedgerPlan(RANGE, { beneficiaryId: OWNER });
      const { rows } = await run(plan);
      const data = dataRows(rows);
      const byMovement = (m: string) =>
        data.filter((r) => r[rows[0].indexOf('movement')] === m);
      expect(byMovement('CREDIT')).toHaveLength(3);
      expect(byMovement('REVERSAL')).toHaveLength(1);
      expect(byMovement('PENDING')).toHaveLength(1);
      expect(byMovement('VOID')).toHaveLength(1);
      const h = rows[0];
      const rev = byMovement('REVERSAL')[0];
      expect(rev[h.indexOf('wallet_twd')]).toBe('-40');
      expect(rev[h.indexOf('wallet_points')]).toBe('-1.40');
      // the reduced original shows its GROSS (100.00), its current value (60.00) is informational
      const reduced = byMovement('CREDIT').find(
        (r) => r[h.indexOf('current_twd')] === '60',
      )!;
      expect(reduced[h.indexOf('gross_twd')]).toBe('100');
      expect(reduced[h.indexOf('wallet_twd')]).toBe('100');
      // the held (PENDING) row is informational: nothing in the wallet columns, its amount in held_twd
      const pend = byMovement('PENDING')[0];
      expect([
        pend[h.indexOf('wallet_twd')],
        pend[h.indexOf('wallet_points')],
        pend[h.indexOf('held_twd')],
      ]).toEqual(['0', '0', '50']);
      expect(byMovement('VOID')[0][h.indexOf('wallet_twd')]).toBe('0');
      expect(byMovement('VOID')[0][h.indexOf('held_twd')]).toBe('0');
      // wallet net = credits + reversals = 100 + 100 + 999 - 40
      const s = await svc.summary(plan);
      expect(
        (s as unknown as { walletNet: { twd: string; points: string } })
          .walletNet,
      ).toEqual({ twd: '1159.00', points: '14.60' }); // 3.5+3.5+9-1.4
      expect(s.rowCount).toBe(data.length);
    });

    it('INV-R5 property: row sums per movement = SQL aggregates = an independent oracle (seeded random ledgers)', async () => {
      const rnd = prng(2026);
      const who = U(8800);
      await ds.query(
        `INSERT INTO users (id, email, password_hash, full_name, roles) VALUES ($1,'ledger@example.com','x','Ledger','SELLER')`,
        [who],
      );
      const oracle: Record<string, { n: number; twd: bigint; pts: bigint }> =
        {};
      const add = (m: string, twd: bigint, pts: bigint) => {
        const o = (oracle[m] ??= { n: 0, twd: 0n, pts: 0n });
        o.n += 1;
        o.twd += twd;
        o.pts += pts;
      };
      for (let i = 0; i < 40; i += 1) {
        const r = rnd();
        const twd = BigInt(Math.floor(rnd() * 500000));
        const pts = BigInt(Math.floor(rnd() * 20000));
        const money = (c: bigint) =>
          `${c / 100n}.${String(c % 100n).padStart(2, '0')}`;
        const day = 1 + Math.floor(rnd() * 28);
        if (r < 0.4) {
          await ledger({
            status: 'CREDITED',
            payout: money(twd),
            meta: { points: Number(money(pts)) },
            credited: true,
            wallet: true,
            beneficiary: who,
            day,
          });
          add('CREDIT', twd, pts);
        } else if (r < 0.6) {
          const gross = twd + 12345n;
          await ledger({
            status: 'CREDITED',
            payout: money(twd),
            meta: {
              points: Number(money(pts)),
              refund: { grossTwdCents: Number(gross) },
            },
            credited: true,
            wallet: true,
            beneficiary: who,
            day,
          });
          add('CREDIT', gross, pts);
        } else if (r < 0.75) {
          await ledger({
            status: 'VOID',
            payout: money(twd),
            meta: { reversal: true, points: Number(money(pts)) },
            wallet: true,
            beneficiary: who,
            day,
          });
          add('REVERSAL', -twd, -pts);
        } else if (r < 0.9) {
          await ledger({
            status: 'PENDING',
            payout: money(twd),
            meta: { points: Number(money(pts)) },
            beneficiary: who,
            day,
          });
          add('PENDING', 0n, 0n); // informational: not in the wallet columns
        } else {
          await ledger({
            status: 'VOID',
            payout: '0.00',
            beneficiary: who,
            day,
          });
          add('VOID', 0n, 0n);
        }
      }
      const plan = svc.commissionLedgerPlan(RANGE, { beneficiaryId: who });
      const { rows } = await run(plan);
      const h = rows[0];
      const data = dataRows(rows);
      const fromRows: Record<string, { n: number; twd: bigint; pts: bigint }> =
        {};
      for (const r of data) {
        const m = r[h.indexOf('movement')];
        const o = (fromRows[m] ??= { n: 0, twd: 0n, pts: 0n });
        o.n += 1;
        o.twd += cents(r[h.indexOf('wallet_twd')]);
        o.pts += cents(r[h.indexOf('wallet_points')]);
      }
      expect(fromRows).toEqual(oracle);
      const s = (await svc.summary(plan)) as unknown as {
        byMovement: Record<
          string,
          { rows: number; walletTwd: string; walletPoints: string }
        >;
      };
      for (const [m, v] of Object.entries(oracle)) {
        expect({
          m,
          rows: s.byMovement[m].rows,
          twd: cents(s.byMovement[m].walletTwd),
          points: cents(s.byMovement[m].walletPoints),
        }).toEqual({ m, rows: v.n, twd: v.twd, points: v.pts });
      }
      // TOTAL lines in the file say the same
      for (const t of totalRows(rows).filter((r) => r[h.indexOf('movement')])) {
        const m = t[h.indexOf('movement')];
        expect(cents(t[h.indexOf('wallet_twd')])).toBe(oracle[m].twd);
      }
    });

    it('CREDIT rows are dated by credited_at: created in September, credited in October = October only; held-then-voided keeps its own date; the commission export ties to the wallet export', async () => {
      const who = U(8810);
      await ds.query(
        `INSERT INTO users (id, email, password_hash, full_name, roles) VALUES ($1,'ties@example.com','x','Ties','SELLER')`,
        [who],
      );
      const sep = parseRange('2026-09-01', '2026-09-30');
      const created = new Date('2026-09-20T05:00:00.000Z');
      const credited = new Date('2026-10-10T05:00:00.000Z');
      await ledger({
        status: 'CREDITED',
        payout: '80.00',
        meta: { points: 2.5 },
        wallet: true,
        beneficiary: who,
        createdAt: created,
        creditedAt: credited,
      });
      await ledger({
        status: 'VOID',
        payout: '0.00',
        beneficiary: who,
        createdAt: created,
      });
      await ledger({
        status: 'PENDING',
        payout: '10.00',
        meta: { points: 1 },
        beneficiary: who,
        createdAt: created,
      });
      const oct = await run(
        svc.commissionLedgerPlan(RANGE, { beneficiaryId: who }),
      );
      const septR = await run(
        svc.commissionLedgerPlan(sep, { beneficiaryId: who }),
      );
      const h = oct.rows[0];
      expect(dataRows(oct.rows).map((r) => r[h.indexOf('movement')])).toEqual([
        'CREDIT',
      ]);
      expect(
        dataRows(septR.rows)
          .map((r) => r[septR.rows[0].indexOf('movement')])
          .sort(),
      ).toEqual(['PENDING', 'VOID']);
      const row = dataRows(oct.rows)[0];
      expect(row[h.indexOf('movement_at_utc')]).toBe(
        '2026-10-10T05:00:00.000Z',
      );
      expect(row[h.indexOf('row_created_utc')]).toBe(
        '2026-09-20T05:00:00.000Z',
      );
      // re-running the past range later gives the same rows (the credit happening later does not rewrite September)
      expect(dataRows(septR.rows)).toHaveLength(2);
      // ties to the wallet export: its transaction is at the credit instant
      await ds.query(
        `INSERT INTO wallet_transactions (wallet_id, user_id, direction, reason, amount, available_after, frozen_after, created_at) VALUES ($1,$2,'IN','REFERRAL','2.50','2.50','0',$3)`,
        [U(97001), who, credited],
      );
      const wal = await run(svc.walletTransactionsPlan(RANGE, { userId: who }));
      expect(
        cents(dataRows(wal.rows)[0][wal.rows[0].indexOf('amount_signed')]),
      ).toBe(cents(row[h.indexOf('wallet_points')]));
    });

    it('CREDIT wallet_twd is net of what was cut while the row was held (refund between hold and credit); later reversals only carry the reduction after the credit', async () => {
      const who = U(8811);
      await ds.query(
        `INSERT INTO users (id, email, password_hash, full_name, roles) VALUES ($1,'held@example.com','x','Held','SELLER')`,
        [who],
      );
      // 100.00 gross, 25.00 cut while held, credited at 75.00 (flag not yet set by a reconcile)
      await ledger({
        status: 'CREDITED',
        payout: '75.00',
        meta: {
          points: 3,
          refund: {
            grossTwdCents: 10000,
            byOrder: {
              o1: { applied: 1, reducedTwd: 2500, rac: 0, debitedPts: 0 },
            },
          },
        },
        credited: true,
        wallet: true,
        beneficiary: who,
      });
      // credited, then reconciled: racTotal remembers the held cut; a later 10.00 reduction is a reverse row
      await ledger({
        status: 'CREDITED',
        payout: '65.00',
        meta: {
          points: 3,
          refund: {
            credited: true,
            racTotal: 2500,
            grossTwdCents: 10000,
            byOrder: {
              o1: { applied: 1, reducedTwd: 3500, rac: 2500, debitedPts: 30 },
            },
          },
        },
        credited: true,
        wallet: true,
        beneficiary: who,
      });
      await ledger({
        status: 'VOID',
        payout: '10.00',
        meta: { reversal: true, points: 0.3 },
        wallet: true,
        beneficiary: who,
      });
      const plan = svc.commissionLedgerPlan(RANGE, { beneficiaryId: who });
      const { rows } = await run(plan);
      const h = rows[0];
      expect(
        dataRows(rows)
          .map((r) => [
            r[h.indexOf('movement')],
            r[h.indexOf('gross_twd')],
            r[h.indexOf('wallet_twd')],
          ])
          .sort(),
      ).toEqual(
        [
          ['CREDIT', '100', '75'],
          ['CREDIT', '100', '75'],
          ['REVERSAL', '0', '-10'],
        ].sort(),
      );
      const s = (await svc.summary(plan)) as unknown as {
        walletNet: { twd: string };
      };
      expect(s.walletNet.twd).toBe('140.00'); // 75 + 75 - 10
    });

    it('hostile beneficiary names are neutralised; range and filters are enforced', async () => {
      const { rows } = await run(
        svc.commissionLedgerPlan(RANGE, { beneficiaryId: BUYER }),
      );
      expect(rows).toHaveLength(3); // header + empty TOTAL lines (wallet net, MQ-03 rounding difference)
      await ledger({
        status: 'CREDITED',
        payout: '1.00',
        meta: { points: 1 },
        credited: true,
        wallet: true,
        beneficiary: BUYER,
      });
      const r2 = await run(
        svc.commissionLedgerPlan(RANGE, { beneficiaryId: BUYER }),
      );
      expect(col(r2.rows, 'beneficiary_name').filter(Boolean)[0]).toBe(
        `'=HYPERLINK("http://evil","x")`,
      );
      expect(col(r2.rows, 'beneficiary_email').filter(Boolean)[0]).toBe(
        "'=cmd@evil.example",
      );
      expect(() => parseRange('2026-01-01', '2027-06-01')).toThrow();
      expect(() => parseRange('2026-02-30', '2026-03-01')).toThrow();
      expect(() => parseRange('2026-03-02', '2026-03-01')).toThrow();
      // the day boundary is Asia/Taipei: 2026-10-01 starts at 2026-09-30T16:00Z
      expect(parseRange('2026-10-01', '2026-10-01').from.toISOString()).toBe(
        '2026-09-30T16:00:00.000Z',
      );
    });
  });

  // ───────────────────────── wallet ─────────────────────────
  describe('wallet transactions', () => {
    const RANGE = parseRange('2026-09-01', '2026-09-30');
    let w = 0;
    async function tx(
      direction: 'IN' | 'OUT',
      reason: string,
      amount: string,
      day = 3,
      user = U(8801),
    ) {
      w += 1;
      await ds.query(
        `INSERT INTO wallet_transactions (wallet_id, user_id, direction, reason, amount, available_after, frozen_after, created_at) VALUES ($1,$2,$3,$4,$5,'10.00','0.00',$6)`,
        [
          U(95000 + w),
          user,
          direction,
          reason,
          amount,
          new Date(`2026-09-${String(day).padStart(2, '0')}T03:00:00.000Z`),
        ],
      );
    }

    it('a negative balance after a clawback is exported as a plain number (MQ-04)', async () => {
      await ds.query(
        `INSERT INTO wallet_transactions (wallet_id, user_id, direction, reason, amount, available_after, frozen_after, created_at) VALUES ($1,$2,'OUT','REFERRAL','120.00','-70.00','0.00','2026-09-05T03:00:00.000Z')`,
        [U(96500), U(8870)],
      );
      const { rows } = await run(svc.walletTransactionsPlan(RANGE, { userId: U(8870) }));
      const row = dataRows(rows)[0];
      expect(row[rows[0].indexOf('amount_signed')]).toBe('-120');
      expect(row[rows[0].indexOf('available_after')]).toBe('-70');
    });

    it('signed points, per direction / reason totals, boundaries by Taipei day, keyset paging across more pages than rows per page', async () => {
      const rnd = prng(7);
      let net = 0n,
        inn = 0n,
        out = 0n;
      for (let i = 0; i < 30; i += 1) {
        const c = BigInt(1 + Math.floor(rnd() * 100000));
        const amount = `${c / 100n}.${String(c % 100n).padStart(2, '0')}`;
        const dir = rnd() < 0.6 ? 'IN' : 'OUT';
        await tx(
          dir,
          dir === 'IN' ? 'REFERRAL' : 'P2P',
          amount,
          1 + Math.floor(rnd() * 28),
        );
        if (dir === 'IN') {
          net += c;
          inn += c;
        } else {
          net -= c;
          out -= c;
        }
      }
      await tx('IN', 'ADJUST', '5.00', 28); // 28 Sep 03:00Z: inside
      net += 500n;
      inn += 500n;
      // just outside: 30 Sep 16:00Z is 1 Oct 00:00 Taipei
      await ds.query(
        `INSERT INTO wallet_transactions (wallet_id, user_id, direction, reason, amount, available_after, frozen_after, created_at) VALUES ($1,$2,'IN','ADJUST','777.00','0','0','2026-09-30T16:00:00.000Z')`,
        [U(96000), U(8801)],
      );
      const plan = svc.walletTransactionsPlan(RANGE, { userId: U(8801) });
      svc.pageSize = 4;
      const { parts, rows } = await run(plan);
      expect(parts.length).toBeGreaterThanOrEqual(1 + Math.ceil(31 / 4)); // header + pages + totals
      const data = dataRows(rows);
      expect(data).toHaveLength(31);
      expect(
        new Set(col(rows, 'tx_id').filter((v) => !v.startsWith('TOTAL'))).size,
      ).toBe(31); // no row twice, none skipped
      const sum = data.reduce(
        (a, r) => a + cents(r[rows[0].indexOf('amount_signed')]),
        0n,
      );
      expect(sum).toBe(net);
      const s = (await svc.summary(plan)) as unknown as {
        net: string;
        in: string;
        out: string;
        rowCount: number;
      };
      expect([cents(s.net), cents(s.in), cents(s.out), s.rowCount]).toEqual([
        net,
        inn,
        out,
        31,
      ]);
      const direct = BigInt(
        (
          await ds.query(
            `SELECT COALESCE(SUM(CASE WHEN direction='OUT' THEN -amount ELSE amount END) * 100, 0)::bigint::text AS s FROM wallet_transactions WHERE user_id = $1 AND created_at >= $2 AND created_at < $3`,
            [U(8801), RANGE.from, RANGE.to],
          )
        )[0].s,
      );
      expect(sum).toBe(direct);
      expect(
        col(rows, 'unit')
          .filter(Boolean)
          .every((u) => u === 'PTS'),
      ).toBe(true);
    });

    it('the snapshot is stable: rows inserted while the export is being read do not appear and do not break it', async () => {
      const mine = U(8802);
      for (let i = 0; i < 12; i += 1) {
        await tx('IN', 'ADJUST', '1.00', 1 + i, mine);
      }
      const plan = svc.walletTransactionsPlan(RANGE, { userId: mine });
      svc.pageSize = 3;
      const { chunks } = await svc.open(plan, ACC);
      const parts: string[] = [];
      let inserted = false;
      for await (const c of chunks) {
        parts.push(c);
        if (!inserted && parts.length === 2) {
          await tx('IN', 'ADJUST', '1.00', 10, mine);
          inserted = true;
        }
      }
      expect(inserted).toBe(true);
      const rows = parseCsv(parts.join(''));
      expect(dataRows(rows)).toHaveLength(12); // the late row (13th) is not part of this export
    });

    describe('hardening (review round 1: A3, security M2, M3)', () => {
      const who = U(8830);
      const plan = () => svc.walletTransactionsPlan(RANGE, { userId: who });
      const activeCount = () => limiter.size;
      beforeAll(async () => {
        for (let d = 1; d <= 9; d += 1)
          await tx('IN', 'ADJUST', '1.00', d, who);
      });

      it('A3: a failure after the first byte ends the file with an #ERROR line (never a complete-looking CSV), audits .failed and frees the slot', async () => {
        svc.pageSize = 2;
        const real = plan();
        let calls = 0;
        const flaky = {
          ...real,
          page: async (...a: Parameters<typeof real.page>) => {
            calls += 1;
            if (calls >= 3) throw new Error('connection lost');
            return real.page(...a);
          },
        };
        const { chunks } = await svc.open(flaky, ACC);
        const parts: string[] = [];
        // the marker is followed by an abort of the response (a loader that ignores the marker fails too)
        await expect(
          (async () => {
            for await (const c of chunks) parts.push(c);
          })(),
        ).rejects.toBeInstanceOf(ExportAbortedError);
        const text = parts.join('');
        expect(text.startsWith('\uFEFF')).toBe(true);
        expect(text.trimEnd().split('\r\n').pop()).toMatch(
          /^#ERROR,export failed after \d+ rows/,
        );
        expect(text).not.toMatch(/TOTAL/);
        expect(audit.error).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'admin.export.wallet_transactions.failed',
            actorId: ACC.id,
          }),
        );
        expect(
          audit.info.mock.calls.map((c) => (c[0] as { action: string }).action),
        ).not.toContain('admin.export.wallet_transactions.completed');
        expect(activeCount()).toBe(0);
      });

      it('A3: an oversize export fails in open() (422) before any header is possible, and releases its slot', async () => {
        process.env.ACCOUNTING_EXPORT_MAX_ROWS = '3';
        await expect(svc.open(plan(), ACC)).rejects.toMatchObject({
          status: 422,
        });
        expect(activeCount()).toBe(0);
        process.env.ACCOUNTING_EXPORT_MAX_ROWS = '9';
        const { chunks } = await svc.open(plan(), ACC); // exactly the cap is fine
        for await (const c of chunks) void c;
      });

      it('M2: at most 2 exports per user at once (429), other users unaffected, dispose is idempotent and frees the slot', async () => {
        const a = await svc.open(plan(), ACC);
        const b = await svc.open(plan(), ACC);
        await expect(svc.open(plan(), ACC)).rejects.toMatchObject({
          status: 429,
        });
        const other = await svc.open(plan(), { id: U(7001) } as AuthUser);
        await other.dispose();
        await a.dispose();
        await a.dispose();
        const c = await svc.open(plan(), ACC);
        await b.dispose();
        await c.dispose();
        expect(activeCount()).toBe(0);
      });

      it('M2: opened-but-never-read exports do not leak connections (60 open/dispose rounds on a pool of 10)', async () => {
        for (let i = 0; i < 60; i += 1) {
          const e = await svc.open(plan(), ACC);
          await e.dispose();
        }
        expect(activeCount()).toBe(0);
      });

      it('M2: the snapshot connection has statement and idle timeouts (an abandoned export is closed by the database)', async () => {
        svc.idleInTransactionTimeoutMs = 300;
        const e = await svc.open(plan(), ACC);
        await new Promise((r) => setTimeout(r, 900));
        const parts: string[] = [];
        try {
          for await (const c of e.chunks) parts.push(c);
        } catch {
          /* aborted after the marker */
        }
        // the session was terminated while idle: the file says so and the slot is free
        expect(parts.join('')).toMatch(/#ERROR|^$/);
        expect(activeCount()).toBe(0);
        svc.idleInTransactionTimeoutMs = 300_000;
      });

      it('global cap: with 6 running exports (any users) the next one is a 429 until one finishes', async () => {
        limiter.global = 3;
        const held = [
          await svc.open(plan(), { id: U(7101) } as AuthUser),
          await svc.open(plan(), { id: U(7102) } as AuthUser),
          await svc.open(plan(), { id: U(7103) } as AuthUser),
        ];
        await expect(
          svc.open(plan(), { id: U(7104) } as AuthUser),
        ).rejects.toMatchObject({ status: 429 });
        await held[0].dispose();
        const again = await svc.open(plan(), { id: U(7104) } as AuthUser);
        await again.dispose();
        for (const h of held.slice(1)) await h.dispose();
        limiter.global = 6;
        expect(activeCount()).toBe(0);
      });

      it('L1: a statement timeout while opening is a clean 503 EXPORT_TIMEOUT (not a 500) and frees the slot', async () => {
        svc.statementTimeoutMs = 50;
        const real = plan();
        const slow = {
          ...real,
          count: async (q: Parameters<typeof real.count>[0]) => {
            await q('SELECT pg_sleep(0.5)');
            return 0;
          },
        };
        await expect(svc.open(slow, ACC)).rejects.toMatchObject({
          status: 503,
        });
        expect(activeCount()).toBe(0);
        svc.statementTimeoutMs = 120_000;
      });

      it('N2: a limiter whose Redis never answers cannot hang dispose(): the database connection is released first (60 rounds on a pool of 10)', async () => {
        const hung = new (class extends InMemoryExportLimiter {
          release(u: string, id: string): Promise<void> {
            void super.release(u, id); // the slot is freed, the answer never comes
            return new Promise(() => undefined); // black hole
          }
        })();
        const s2 = new AccountingExportService(
          ds,
          audit as never,
          { get: async () => null } as never,
          hung,
        );
        s2.pageSize = 3;
        for (let i = 0; i < 60; i += 1) {
          const e = await s2.open(plan(), {
            id: U(7300 + (i % 5)),
          } as AuthUser);
          await Promise.race([
            e.dispose(),
            new Promise((_r, rej) =>
              setTimeout(() => rej(new Error('dispose hung')), 3000),
            ),
          ]);
        }
      });

      it('N3: a lost lease that cannot be re-taken stops the export (marker + abort) instead of exceeding the cap', async () => {
        const lost = new (class extends InMemoryExportLimiter {
          renew(): Promise<boolean> {
            return Promise.resolve(false);
          }
        })();
        const s2 = new AccountingExportService(
          ds,
          audit as never,
          { get: async () => null } as never,
          lost,
        );
        s2.pageSize = 2;
        s2.heartbeatMs = () => 20;
        const e = await s2.open(plan(), ACC);
        await new Promise((r) => setTimeout(r, 200)); // the heartbeat learns the lease is gone
        const parts: string[] = [];
        await expect(
          (async () => {
            for await (const c of e.chunks) parts.push(c);
          })(),
        ).rejects.toBeInstanceOf(ExportAbortedError);
        expect(parts.join('')).toMatch(/#ERROR/);
        expect(lost.size).toBe(0);
      });

      it('M3: the refund-case export needs a range and every range is limited to 366 days', () => {
        expect(() =>
          parseRefundCaseFilter({}, { requireRange: true }),
        ).toThrow();
        expect(() =>
          parseRefundCaseFilter({ from: '2026-01-01' }, { requireRange: true }),
        ).toThrow();
        expect(() =>
          parseRefundCaseFilter({ from: '2025-01-01', to: '2026-06-01' }),
        ).toThrow();
        expect(() =>
          parseRefundCaseFilter(
            { from: '2025-11-20', to: '2026-11-20' },
            { requireRange: true },
          ),
        ).not.toThrow();
      });
    });
  });
});
