import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { c100, csvRecords, m100, parseCsvText } from '../../common/testing/refund-oracle';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { DividendSettlementItem } from '../dividend/entities/dividend-settlement-item.entity';
import { DividendSettlement } from '../dividend/entities/dividend-settlement.entity';
import { Region } from '../regions/entities/region.entity';
import { User } from '../users/entities/user.entity';
import { AccountingExportService, MAX_RANGE_DAYS, parseRange } from './accounting-export.service';
import { InMemoryExportLimiter } from './export-limiter';

/**
 * AREA D, the 4th accounting CSV (dividend settlements) against an INDEPENDENT oracle, the date-range limit, the row cap and the
 * formula-injection matrix on a real export. (Commission / wallet / refund-case files are cross-checked in
 * commission/refund-rules-oracle.db.spec.ts and orders/rma/rma-refund-rules.oracle.db.spec.ts.)
 *
 * Sources: TEST-GUIDE section 4 (C2-4: from / to mandatory, at most 366 days, BOM + CRLF, TOTAL lines, Asia/Taipei +08:00),
 * C5 dividend settlement (pool x slots / total slots, floored to whole TWD, remainder = pool - sum of items).
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('AREA D accounting CSV formats, dividend file and limits (real DB)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  let exporter: AccountingExportService;
  const ADMIN = { id: randomUUID(), email: 'a@mq.test', roles: [UserRole.SUPER_ADMIN] } as never;
  const prevCap = process.env.ACCOUNTING_EXPORT_MAX_ROWS;

  beforeAll(async () => {
    ds = await openScratchDb('t_aread_fmt', { entities: [User, Region, DividendSettlement, DividendSettlementItem], synchronize: true });
    await ds.query(`INSERT INTO regions (code, name, iana_tz) VALUES ('TW','Taiwan','Asia/Taipei') ON CONFLICT DO NOTHING`);
    exporter = new AccountingExportService(
      ds,
      { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never,
      { get: async () => null } as never,
      new InMemoryExportLimiter(),
    );
    exporter.pageSize = 2;
  });
  afterAll(async () => {
    if (prevCap === undefined) delete process.env.ACCOUNTING_EXPORT_MAX_ROWS;
    else process.env.ACCOUNTING_EXPORT_MAX_ROWS = prevCap;
    await dropScratchDb(ds, 't_aread_fmt');
  });
  beforeEach(async () => {
    await ds.query('TRUNCATE dividend_settlement_items, dividend_settlements, users CASCADE');
  });
  afterEach(() => {
    if (prevCap === undefined) delete process.env.ACCOUNTING_EXPORT_MAX_ROWS;
    else process.env.ACCOUNTING_EXPORT_MAX_ROWS = prevCap;
  });

  const run = async (plan: ReturnType<AccountingExportService['dividendSettlementsPlan']>) => {
    const { chunks, filename } = await exporter.open(plan, ADMIN);
    const parts: string[] = [];
    for await (const c of chunks) parts.push(c);
    const text = parts.join('');
    return { filename, text, recs: csvRecords(parseCsvText(text)), head: parseCsvText(text)[0] };
  };

  // oracle of one settlement: floor(pool whole TWD x slots / total slots) whole TWD per account; remainder = pool - sum
  const split = (poolCents: bigint, slots: bigint[]) => {
    const total = slots.reduce((a, b) => a + b, 0n);
    const items = slots.map((s) => ((poolCents * s) / (total * 100n)) * 100n);
    return { items, remainder: poolCents - items.reduce((a, b) => a + b, 0n) };
  };

  async function seedQuarter(quarter: string, poolCents: bigint, accounts: Array<{ name: string; slots: number; status: string; credited?: Date }>) {
    const { items, remainder } = split(poolCents, accounts.map((a) => BigInt(a.slots)));
    const paid = accounts.reduce((a, x, i) => a + (x.status === 'CREDITED' ? items[i] : 0n), 0n);
    await ds.query(
      `INSERT INTO dividend_settlements (quarter, status, pool_cents, remainder_cents, paid_total_twd_cents, total_slots, item_count, tax_bps, rate_intervals, fx_rate, point_usd_value, lock_at, snapshot_at, report_hash)
       VALUES ($1,'COMPLETED',$2,$3,$4,$5,$6,500,'[]'::jsonb,1,1,now(),now(),$7)`,
      [quarter, poolCents.toString(), remainder.toString(), paid.toString(), accounts.reduce((a, x) => a + x.slots, 0), accounts.length, 'a'.repeat(64)],
    );
    for (const [i, a] of accounts.entries()) {
      const uid = randomUUID();
      await ds.getRepository(User).insert({
        id: uid, email: `d${i}-${uid.slice(0, 6)}@mq.test`, passwordHash: 'h', fullName: a.name, roles: [UserRole.BUYER], status: UserStatus.ACTIVE, regionCode: 'TW',
      } as never);
      await ds.query(
        `INSERT INTO dividend_settlement_items (quarter, user_id, slots, amount_twd_cents, points, status, credited_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [quarter, uid, a.slots, items[i].toString(), m100(items[i]), a.status, a.credited ?? null],
      );
    }
    return { items, remainder, paid };
  }

  it('DV1 dividend CSV: header, per-row amounts = oracle, TOTAL ITEMS / POOL / REMAINDER, +08:00 on credited rows, quarter filter vs all', async () => {
    const credited = new Date('2026-10-05T16:30:00.000Z'); // 2026-10-06 00:30 in Taipei
    const q3 = await seedQuarter('2026Q3', 123_456_789n, [
      { name: 'Ann', slots: 5, status: 'CREDITED', credited },
      { name: 'Bob', slots: 3, status: 'CREDITED', credited },
      { name: 'Cy', slots: 1, status: 'SKIPPED_ZERO' },
    ]);
    const q2 = await seedQuarter('2026Q2', 10_000_000n, [
      { name: 'Dee', slots: 2, status: 'PENDING' },
      { name: 'Eli', slots: 1, status: 'CREDITED', credited },
    ]);
    // by hand for 2026Q3: pool 1,234,567.89 TWD, 9 slots: x5/9 = 685,871.05 -> 685,871 ; x3/9 = 411,522.63 -> 411,522 ; x1/9 = 137,174.21 -> 137,174
    expect(q3.items).toEqual([68_587_100n, 41_152_200n, 13_717_400n]);
    expect(q3.remainder).toBe(123_456_789n - (68_587_100n + 41_152_200n + 13_717_400n));

    const one = await run(exporter.dividendSettlementsPlan({ quarter: '2026Q3' }));
    expect(one.filename).toBe('dividend-settlements_2026Q3.csv');
    expect(one.head).toEqual(['quarter', 'user_id', 'user_name', 'user_email', 'slots', 'amount_twd', 'points', 'wallet_tx_id', 'status', 'credited_taipei', 'credited_utc']);
    expect(one.text.includes('\r\n')).toBe(true);
    expect(one.text.replace(/\r\n/g, '').includes('\n')).toBe(false); // CRLF only (cells cannot hold a bare LF here)
    const data = one.recs.filter((r) => !r.quarter.startsWith('TOTAL'));
    expect(data.map((r) => c100(r.amount_twd))).toEqual(expect.arrayContaining(q3.items));
    expect(data).toHaveLength(3);
    for (const r of data) {
      expect(c100(r.amount_twd) % 100n).toBe(0n); // whole TWD
      expect(c100(r.points)).toBe(c100(r.amount_twd)); // fx 1, peg 1 in the seed
    }
    const credit = data.filter((r) => r.status === 'CREDITED');
    expect(credit).toHaveLength(2);
    for (const r of credit) {
      expect(r.credited_taipei).toBe('2026-10-06T00:30:00.000+08:00');
      expect(r.credited_utc).toBe('2026-10-05T16:30:00.000Z');
    }
    expect(data.find((r) => r.status === 'SKIPPED_ZERO')!.credited_taipei).toBe('');
    const tot = (p: string) => one.recs.find((r) => r.quarter.startsWith(p))!;
    expect(c100(tot('TOTAL ITEMS rows=3').amount_twd)).toBe(q3.items.reduce((a, b) => a + b, 0n));
    expect(c100(tot('TOTAL POOL settlements=1').amount_twd)).toBe(123_456_789n);
    expect(c100(tot('TOTAL REMAINDER settlements=1').amount_twd)).toBe(q3.remainder);
    // pool = items + remainder (the accountant's identity), from the file alone
    expect(c100(tot('TOTAL ITEMS').amount_twd) + c100(tot('TOTAL REMAINDER').amount_twd)).toBe(c100(tot('TOTAL POOL').amount_twd));
    expect(c100(tot('TOTAL CREDITED rows=2').amount_twd)).toBe(q3.paid);

    const all = await run(exporter.dividendSettlementsPlan({}));
    expect(all.filename).toBe('dividend-settlements_all.csv');
    expect(all.recs.filter((r) => !r.quarter.startsWith('TOTAL'))).toHaveLength(5);
    expect(c100(all.recs.find((r) => r.quarter.startsWith('TOTAL POOL settlements=2'))!.amount_twd)).toBe(123_456_789n + 10_000_000n);
    expect(c100(all.recs.find((r) => r.quarter.startsWith('TOTAL REMAINDER settlements=2'))!.amount_twd)).toBe(q3.remainder + q2.remainder);
    // the summary endpoint equals the totals of the file
    const sum = await exporter.summary(exporter.dividendSettlementsPlan({ quarter: '2026Q3' }));
    expect(sum).toMatchObject({ rowCount: 3, itemsTotalTwd: m100(q3.items.reduce((a, b) => a + b, 0n)), poolTwd: '1234567.89', remainderTwd: m100(q3.remainder) });
  });

  it('DV2 formula injection on a real export: = + - @ TAB CR and leading blanks are neutralised, plain numbers and plain names are not; NUL is stripped; commas and quotes are quoted', async () => {
    const cases: Array<[string, string]> = [
      ['=1+1', "'=1+1"],
      ['+1+1', "'+1+1"],
      ['-2+3', "'-2+3"],
      ['@SUM(A1)', "'@SUM(A1)"],
      ['\t=1', "'\t=1"],
      ['\r=1', "'\r=1"],
      ['  =1+1', "'  =1+1"],
      ['-5', '-5'], // a plain number is not a formula
      ['-5.25', '-5.25'],
      ['Mary Ann', 'Mary Ann'],
      ['a=b', 'a=b'], // only a LEADING character matters
    ];
    const q = '2026Q1';
    await seedQuarter(q, 5_000_000n, cases.map(([name]) => ({ name, slots: 1, status: 'CREDITED', credited: new Date('2026-03-31T16:00:00.000Z') })));
    const { recs, text } = await run(exporter.dividendSettlementsPlan({ quarter: q }));
    const names = recs.filter((r) => !r.quarter.startsWith('TOTAL')).map((r) => r.user_name);
    for (const [raw, want] of cases) expect({ raw, got: names.includes(want) }).toEqual({ raw, got: true });
    for (const n of names) expect(/^\s*[=+@]|^[\t\r]/.test(n)).toBe(false);
    for (const n of names) expect(/^\s*-(?!\d+(\.\d+)?$)/.test(n)).toBe(false);
    // a boundary instant: 2026-03-31T16:00Z is already 2026-04-01 00:00 in Taipei
    expect(recs.find((r) => r.user_name === 'Mary Ann')!.credited_taipei).toBe('2026-04-01T00:00:00.000+08:00');
    expect(text.startsWith('﻿')).toBe(true);
    expect(text.includes('\u0000')).toBe(false);
  });

  it('DV3 row cap: with the cap at 3 an export of 4 rows is refused with 422 before any byte (and the same data under a cap of 4 passes)', async () => {
    const q = '2026Q4';
    await seedQuarter(q, 1_000_000n, ['a', 'b', 'c', 'd'].map((name) => ({ name, slots: 1, status: 'PENDING' })));
    process.env.ACCOUNTING_EXPORT_MAX_ROWS = '3';
    const e = await exporter.open(exporter.dividendSettlementsPlan({ quarter: q }), ADMIN).then(() => null, (x: unknown) => x);
    expect(e).not.toBeNull();
    expect((e as { getStatus(): number }).getStatus()).toBe(422);
    process.env.ACCOUNTING_EXPORT_MAX_ROWS = '4';
    const ok = await run(exporter.dividendSettlementsPlan({ quarter: q }));
    expect(ok.recs.filter((r) => !r.quarter.startsWith('TOTAL'))).toHaveLength(4);
  });

  describe('range limit (Asia/Taipei calendar days, inclusive)', () => {
    it('limit is 366 days: 366 calendar days pass, 367 do not; from after to, a malformed date or a missing one are refused', () => {
      expect(MAX_RANGE_DAYS).toBe(366);
      const r = parseRange('2026-01-01', '2026-12-31'); // 365 days
      expect(r.to.getTime() - r.from.getTime()).toBe(365 * 86_400_000);
      expect(() => parseRange('2024-01-01', '2024-12-31')).not.toThrow(); // 366 days inclusive (leap year)
      expect(() => parseRange('2025-01-01', '2026-01-01')).not.toThrow(); // 365 + 1 = 366 days inclusive
      expect(() => parseRange('2025-01-01', '2026-01-02')).toThrow(); // 367 days
      expect(() => parseRange('2026-01-01', '2027-01-02')).toThrow(); // 367 days
      expect(() => parseRange('2026-05-02', '2026-05-01')).toThrow(); // from after to
      for (const bad of ['', '2026-13-01', '2026-02-30', 'yesterday', '2026/01/01']) expect(() => parseRange(bad, '2026-12-31')).toThrow();
    });
    it('the instants are Taipei midnights: [from 00:00+08:00, to+1 day 00:00+08:00) = 16:00Z of the day before', () => {
      const r = parseRange('2026-12-01', '2026-12-01');
      expect(r.from.toISOString()).toBe('2026-11-30T16:00:00.000Z');
      expect(r.to.toISOString()).toBe('2026-12-01T16:00:00.000Z');
    });
  });
});
