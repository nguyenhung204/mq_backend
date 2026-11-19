import 'reflect-metadata';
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
    svc = new AccountingExportService(
      ds,
      audit as never,
      { get: async () => null } as never,
    );
    svc.now = () => NOW;
    cases = new RefundCasesService(
      ds,
      recorder,
      {} as never,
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
  const cents = (s: string) =>
    BigInt(s.replace('.', '').replace(/^(-?)0+(\d)/, '$1$2') || '0');

  // ───────────────────────── refund cases ─────────────────────────
  describe('refund cases', () => {
    const cancelled = async (
      total: string,
      opts: { buyer?: string; note?: string } = {},
    ) => {
      seq += 1;
      const id = U(2000 + seq);
      await ds.getRepository(Order).insert({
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
      const listSummary = (await cases.summary(filter)).data;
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
          const sqlSum = (await cases.summary(w)).data.amounts.reduce(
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
          at(o.day ?? 5),
          o.credited ? at(o.day ?? 5) : null,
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
      expect(rev[h.indexOf('twd')]).toBe('-40.00');
      expect(rev[h.indexOf('points')]).toBe('-1.40');
      // the reduced original shows its GROSS (100.00), its current value (60.00) is informational
      const reduced = byMovement('CREDIT').find(
        (r) => r[h.indexOf('current_twd')] === '60.00',
      )!;
      expect(reduced[h.indexOf('twd')]).toBe('100.00');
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
          add('PENDING', twd, pts);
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
        o.twd += cents(r[h.indexOf('twd')]);
        o.pts += cents(r[h.indexOf('points')]);
      }
      expect(fromRows).toEqual(oracle);
      const s = (await svc.summary(plan)) as unknown as {
        byMovement: Record<
          string,
          { rows: number; twd: string; points: string }
        >;
      };
      for (const [m, v] of Object.entries(oracle)) {
        expect({
          m,
          rows: s.byMovement[m].rows,
          twd: cents(s.byMovement[m].twd),
          points: cents(s.byMovement[m].points),
        }).toEqual({ m, rows: v.n, twd: v.twd, points: v.pts });
      }
      // TOTAL lines in the file say the same
      for (const t of totalRows(rows).filter((r) => r[h.indexOf('movement')])) {
        const m = t[h.indexOf('movement')];
        expect(cents(t[h.indexOf('twd')])).toBe(oracle[m].twd);
      }
    });

    it('hostile beneficiary names are neutralised; range and filters are enforced', async () => {
      const { rows } = await run(
        svc.commissionLedgerPlan(RANGE, { beneficiaryId: BUYER }),
      );
      expect(rows).toHaveLength(2); // header + empty TOTAL lines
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
  });
});
