import 'reflect-metadata';
import { openDividendSettlementDb, DividendSettlementKit, Q3, KIT_FX, KIT_PEG } from '../../common/testing/dividend-settlement-kit';
import { NotificationType } from '../../common/constants/notification-type';
import { snapshotHash } from './dividend-settlement-calc';
import { DividendSettlements1724830000000 } from '../../database/migrations/1724830000000-DividendSettlements';

/**
 * C5 on real Postgres: INV-D1 (switch off writes nothing), D2 (no double credit, also from several instances), D3 (books balance,
 * BigInt), D4 (frozen snapshot), D5 (points from the stored rate, wallet never negative), D6 (crash between credit and the item
 * update), D7 (unlocked quarter never paid), D8 (ledger reconciliation).
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('dividend auto credit on real Postgres (C5)', () => {
  jest.setTimeout(180000);
  let kit: DividendSettlementKit;
  const pointsOracle = (twd: number) => Math.floor((twd * KIT_FX) / KIT_PEG).toFixed(2); // MQ-03: whole points, cut

  beforeAll(async () => {
    kit = await openDividendSettlementDb('t_c5');
  });
  afterAll(async () => {
    await kit.close();
  });
  beforeEach(async () => {
    await kit.cleanSlate();
  });

  /** 1,000,000 TWD of eligible sales in 2026Q3 (default rate 10% -> pool 100,000 TWD), `slots[i]` slots for user 10+i */
  async function world(slots: number[], totalTwd = '1000000.00') {
    await kit.mkOrder(totalTwd);
    for (let i = 0; i < slots.length; i += 1) {
      const id = await kit.mkUser(10 + i);
      await kit.addSlots(id, slots[i]);
    }
    await kit.setSwitch(true);
  }
  const items = (q = Q3) =>
    kit.ds.query(
      `SELECT id, user_id, slots, amount_twd_cents::text AS cents, points::text AS points, status, wallet_tx_id, meta FROM dividend_settlement_items WHERE quarter = $1 ORDER BY user_id`,
      [q],
    ) as Promise<Array<{ id: string; user_id: string; slots: number; cents: string; points: string; status: string; wallet_tx_id: string | null; meta: Record<string, unknown> | null }>>;
  const settlement = async (q = Q3) =>
    (await kit.ds.query(`SELECT *, pool_cents::text AS pool, remainder_cents::text AS rem, paid_total_twd_cents::text AS paid FROM dividend_settlements WHERE quarter = $1`, [q]))[0];
  const dividendTxs = () =>
    kit.ds.query(`SELECT id, user_id, amount::text AS amount, ref_type, ref_id, reason, meta FROM wallet_transactions WHERE reason = 'DIVIDEND' ORDER BY user_id`) as Promise<
      Array<{ id: string; user_id: string; amount: string; ref_type: string; ref_id: string; reason: string; meta: Record<string, unknown> }>
    >;

  describe('migration and DB guards', () => {
    it('up is idempotent on a sync-built schema, down removes both tables and the functions, up recreates them', async () => {
      const qr = kit.ds.createQueryRunner();
      const m = new DividendSettlements1724830000000();
      await m.up(qr);
      await m.down(qr);
      expect(await kit.ds.query(`SELECT to_regclass('dividend_settlements') AS a, to_regclass('dividend_settlement_items') AS b`)).toEqual([{ a: null, b: null }]);
      expect(await kit.ds.query(`SELECT proname FROM pg_proc WHERE proname LIKE 'dividend_settlement%' AND pronamespace = (SELECT oid FROM pg_namespace WHERE nspname = current_schema())`)).toEqual([]);
      await m.up(qr);
      await m.up(qr);
      await qr.release();
      const trg = await kit.ds.query(
        `SELECT tgname FROM pg_trigger WHERE tgrelid IN ('dividend_settlements'::regclass, 'dividend_settlement_items'::regclass) AND NOT tgisinternal ORDER BY 1`,
      );
      expect(trg.map((t: { tgname: string }) => t.tgname)).toEqual([
        'trg_dividend_settlement_items_guard',
        'trg_dividend_settlement_items_no_truncate',
        'trg_dividend_settlements_guard',
        'trg_dividend_settlements_no_truncate',
      ]);
    });

    it('a settlement row cannot change its snapshot, be deleted, truncated, or leave a terminal state; items likewise', async () => {
      await world([5, 95]);
      await kit.service.runQuarter(Q3);
      const s = await settlement();
      expect(s.status).toBe('COMPLETED');
      for (const set of ["pool_cents = pool_cents + 1", "remainder_cents = remainder_cents + 1", "item_count = 0", "fx_rate = 1", "point_usd_value = 1", "tax_bps = 5", "report_hash = repeat('a', 64)", "lock_at = now()", "snapshot_at = now()", "rate_intervals = '[]'::jsonb", "total_slots = 1"]) {
        await expect(kit.ds.query(`UPDATE dividend_settlements SET ${set} WHERE quarter = $1`, [Q3])).rejects.toThrow(/immutable/);
      }
      await expect(kit.ds.query(`UPDATE dividend_settlements SET status = 'RUNNING' WHERE quarter = $1`, [Q3])).rejects.toThrow(/cannot change/);
      await expect(kit.ds.query(`DELETE FROM dividend_settlements`)).rejects.toThrow(/never deleted/);
      await expect(kit.ds.query(`TRUNCATE dividend_settlements CASCADE`)).rejects.toThrow(/never truncated/);
      await expect(kit.ds.query(`TRUNCATE dividend_settlement_items`)).rejects.toThrow(/never truncated/);
      await expect(kit.ds.query(`DELETE FROM dividend_settlement_items`)).rejects.toThrow(/never deleted/);
      for (const set of ["amount_twd_cents = amount_twd_cents + 1", "points = 1", "slots = 1", "user_id = quarter::text::uuid"]) {
        await expect(kit.ds.query(`UPDATE dividend_settlement_items SET ${set}`)).rejects.toThrow();
      }
      await expect(kit.ds.query(`UPDATE dividend_settlement_items SET status = 'PENDING', wallet_tx_id = NULL`)).rejects.toThrow(/cannot change/);
      await expect(
        kit.ds.query(`INSERT INTO dividend_settlement_items (quarter, user_id, slots, amount_twd_cents, points) VALUES ($1, $2, 1, 100, 1)`, [Q3, kit.U(77)]),
      ).rejects.toThrow(/no item can be added/);
    });

    it('CHECKs: statuses, negative amounts, pending-with-tx, unique (quarter, user) and unique wallet transaction', async () => {
      await world([5, 95]);
      await kit.service.runQuarter(Q3);
      const base = `INSERT INTO dividend_settlements (quarter, status, pool_cents, remainder_cents, total_slots, item_count, tax_bps, rate_intervals, fx_rate, point_usd_value, lock_at, snapshot_at, report_hash)`;
      const hash = 'a'.repeat(64);
      await expect(kit.ds.query(`${base} VALUES ('2026Q2', 'DONE', 0, 0, 0, 0, 0, '[]', 1, 1, now(), now(), '${hash}')`)).rejects.toThrow(/ck_dividend_settlements_status/);
      await expect(kit.ds.query(`${base} VALUES ('2026Q2', 'RUNNING', -1, 0, 0, 0, 0, '[]', 1, 1, now(), now(), '${hash}')`)).rejects.toThrow(/ck_dividend_settlements_amounts/);
      await expect(kit.ds.query(`${base} VALUES ('2026Q2', 'RUNNING', 5, 6, 0, 0, 0, '[]', 1, 1, now(), now(), '${hash}')`)).rejects.toThrow(/ck_dividend_settlements_amounts/);
      await expect(kit.ds.query(`${base} VALUES ('2026Q2', 'RUNNING', 5, 0, 0, 0, 0, '[]', 0, 1, now(), now(), '${hash}')`)).rejects.toThrow(/ck_dividend_settlements_fx/);
      await expect(kit.ds.query(`${base} VALUES ('2026Q9', 'RUNNING', 5, 0, 0, 0, 0, '[]', 1, 1, now(), now(), '${hash}')`)).rejects.toThrow(/ck_dividend_settlements_quarter/);
      await expect(kit.ds.query(`${base} VALUES ('${Q3}', 'RUNNING', 5, 0, 0, 0, 0, '[]', 1, 1, now(), now(), '${hash}')`)).rejects.toThrow(/uq_dividend_settlements_quarter/);
      await kit.ds.query(`${base} VALUES ('2026Q2', 'RUNNING', 5, 0, 0, 0, 0, '[]', 1, 1, now(), now(), '${hash}')`);
      const one = (extra: string, u = 3) =>
        kit.ds.query(`INSERT INTO dividend_settlement_items (quarter, user_id, slots, amount_twd_cents, points${extra.split('|')[0]}) VALUES ('2026Q2', '${kit.U(u)}', 1, 100, 1${extra.split('|')[1] ?? ''})`);
      await expect(kit.ds.query(`INSERT INTO dividend_settlement_items (quarter, user_id, slots, amount_twd_cents, points) VALUES ('2026Q2', '${kit.U(3)}', 1, -1, 1)`)).rejects.toThrow(/ck_dividend_settlement_items_amounts/);
      await expect(kit.ds.query(`INSERT INTO dividend_settlement_items (quarter, user_id, slots, amount_twd_cents, points) VALUES ('2026Q2', '${kit.U(3)}', 0, 1, 1)`)).rejects.toThrow(/ck_dividend_settlement_items_amounts/);
      // the insert guard answers first; with it off (a DBA session) the CHECKs are the second line
      await expect(one(', status|, \'NOPE\'')).rejects.toThrow(/cannot be inserted/);
      await kit.ds.query(`ALTER TABLE dividend_settlement_items DISABLE TRIGGER USER`);
      await expect(one(', status|, \'NOPE\'')).rejects.toThrow(/ck_dividend_settlement_items_status/);
      await expect(one(', wallet_tx_id|, gen_random_uuid()')).rejects.toThrow(/ck_dividend_settlement_items_tx/);
      await kit.ds.query(`ALTER TABLE dividend_settlement_items ENABLE TRIGGER USER`);
      await one('|');
      await expect(one('|')).rejects.toThrow(/uq_dividend_settlement_items_quarter_user/);
      const [credited] = await items();
      const asCredited = `INSERT INTO dividend_settlement_items (quarter, user_id, slots, amount_twd_cents, points, status, wallet_tx_id) VALUES ('2026Q2', '${kit.U(4)}', 1, 100, 1, 'CREDITED', '${credited.wallet_tx_id}')`;
      await expect(kit.ds.query(asCredited)).rejects.toThrow(/cannot be inserted as CREDITED/); // nothing is born paid
      await kit.ds.query(`ALTER TABLE dividend_settlement_items DISABLE TRIGGER USER`);
      await expect(kit.ds.query(asCredited)).rejects.toThrow(/uq_dividend_settlement_items_wallet_tx/);
      await kit.ds.query(`ALTER TABLE dividend_settlement_items ENABLE TRIGGER USER`);
      const orphan = `INSERT INTO dividend_settlement_items (quarter, user_id, slots, amount_twd_cents, points) VALUES ('2026Q1', '${kit.U(4)}', 1, 100, 1)`;
      await expect(kit.ds.query(orphan)).rejects.toThrow(/no item can be added/);
      await kit.ds.query(`ALTER TABLE dividend_settlement_items DISABLE TRIGGER USER`);
      await expect(kit.ds.query(orphan)).rejects.toThrow(/fk_dividend_settlement_items_quarter/);
      await kit.ds.query(`ALTER TABLE dividend_settlement_items ENABLE TRIGGER USER`);
    });

    it('COMPLETED is refused by the database itself while an item is pending or the books do not balance', async () => {
      await world([5, 95]);
      await kit.setSwitch(true);
      let n = 0;
      kit.service.beforeItem = async () => {
        n += 1;
        if (n === 2) await kit.setSwitch(false);
      };
      const r = await kit.service.runQuarter(Q3);
      expect(r).toMatchObject({ outcome: 'PARTIAL', credited: 1, pending: 1 });
      await expect(kit.ds.query(`UPDATE dividend_settlements SET status = 'COMPLETED' WHERE quarter = $1`, [Q3])).rejects.toThrow(/cannot complete: 1 pending/);
      await kit.setSwitch(true);
      kit.service.beforeItem = null;
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'COMPLETED', credited: 1, pending: 0 });
      // a wrong paid total or a different pool can never be written (completed rows are terminal; here a fresh RUNNING one)
      const hash = 'b'.repeat(64);
      await kit.ds.query(
        `INSERT INTO dividend_settlements (quarter, status, pool_cents, remainder_cents, total_slots, item_count, tax_bps, rate_intervals, fx_rate, point_usd_value, lock_at, snapshot_at, report_hash)
         VALUES ('2026Q2', 'RUNNING', 1000, 100, 1, 1, 0, '[]', 1, 1, now(), now(), '${hash}')`,
      );
      await kit.ds.query(`INSERT INTO dividend_settlement_items (quarter, user_id, slots, amount_twd_cents, points, status) VALUES ('2026Q2', '${kit.U(1)}', 1, 800, 1, 'SKIPPED_ZERO')`);
      await expect(kit.ds.query(`UPDATE dividend_settlements SET status = 'COMPLETED', paid_total_twd_cents = 0 WHERE quarter = '2026Q2'`)).rejects.toThrow(/does not balance/);
      await kit.ds.query(`ALTER TABLE dividend_settlement_items DISABLE TRIGGER USER`);
      await kit.ds.query(`UPDATE dividend_settlement_items SET amount_twd_cents = 900 WHERE quarter = '2026Q2'`);
      await kit.ds.query(`ALTER TABLE dividend_settlement_items ENABLE TRIGGER USER`);
      await expect(kit.ds.query(`UPDATE dividend_settlements SET status = 'COMPLETED', paid_total_twd_cents = 0 WHERE quarter = '2026Q2'`)).resolves.toBeDefined();
      await expect(kit.ds.query(`UPDATE dividend_settlements SET status = 'RUNNING' WHERE quarter = '2026Q2'`)).rejects.toThrow(/cannot change/);
    });
  });

  describe('no credit once a settlement is FAILED, and a snapshot race', () => {
    it('the database refuses to pay or skip an item of a settlement that is not RUNNING (trigger), even if the application checked too early', async () => {
      await world([5, 95]);
      let n = 0;
      kit.service.beforeItem = async () => {
        n += 1;
        if (n === 2) await kit.setSwitch(false);
      };
      await kit.service.runQuarter(Q3); // one paid, one pending
      kit.service.beforeItem = null;
      await kit.ds.query(`UPDATE dividend_settlements SET status = 'FAILED', finished_at = now() WHERE quarter = $1`, [Q3]);
      await expect(kit.ds.query(`UPDATE dividend_settlement_items SET status = 'CREDITED' WHERE status = 'PENDING'`)).rejects.toThrow(/can no longer be paid/);
      await expect(kit.ds.query(`UPDATE dividend_settlement_items SET status = 'SKIPPED_NO_WALLET' WHERE status = 'PENDING'`)).rejects.toThrow(/can no longer be paid/);
      // and through the service, with the switch on: HALTED, no transaction
      await kit.setSwitch(true);
      const before = await kit.count('wallet_transactions');
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'FAILED', credited: 0 });
      expect(await kit.count('wallet_transactions')).toBe(before);
    });

    it('switch turned off while the report is being computed: the snapshot transaction sees it and writes nothing', async () => {
      await world([5, 95]);
      const real = await kit.report.report(Q3);
      const spy = jest.spyOn(kit.report, 'report').mockImplementation(async () => {
        await kit.setSwitch(false);
        return real;
      });
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'DISABLED' });
      spy.mockRestore();
      expect(await kit.count('dividend_settlements')).toBe(0);
      expect(await kit.count('dividend_settlement_items')).toBe(0);
      expect(await kit.count('wallet_transactions')).toBe(0);
      expect(await kit.count('audit_logs')).toBe(0);
    });

    it('two instances compute different reports at the same time: the one that inserts first wins, the other keeps the stored snapshot and its own numbers are dropped', async () => {
      await world([3, 7]);
      const slow = await kit.sibling();
      try {
        const real = await slow.report.report(Q3);
        let release: () => void = () => undefined;
        const gate = new Promise<void>((r) => {
          release = r;
        });
        // the slow instance has already read a (bigger, stale) report when the fast one settles the quarter
        jest.spyOn(slow.report, 'report').mockImplementation(async () => {
          await gate;
          return { ...real, totals: { ...real.totals, poolCents: real.totals.poolCents * 2 }, byAccount: real.byAccount.map((a) => ({ ...a, shareNtd: a.shareNtd * 2 })) } as never;
        });
        const slowRun = slow.service.runQuarter(Q3);
        await new Promise((r) => setTimeout(r, 200));
        expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'COMPLETED', snapshotCreated: true });
        const frozen = await items();
        release();
        const r = await slowRun;
        expect(r.snapshotCreated).toBe(false);
        expect(await items()).toEqual(frozen);
        expect(await kit.count('dividend_settlements')).toBe(1);
        expect((await settlement()).pool).toBe('10000000');
        expect(await dividendTxs()).toHaveLength(2);
      } finally {
        jest.restoreAllMocks();
        await slow.close();
      }
    });
  });

  describe('INV-D1: switch off writes nothing', () => {
    it('cron path and run path with the switch off (never set, and set to false) leave every C5 table, the wallets and the audit log untouched', async () => {
      await kit.mkOrder('1000000.00');
      await kit.addSlots(await kit.mkUser(10), 5);
      await kit.addSlots(await kit.mkUser(11), 95);
      for (const state of [null, false] as const) {
        await kit.setSwitch(state);
        const before = {
          wallets: await kit.ds.query(`SELECT md5(string_agg(w::text, '|' ORDER BY id)) AS h FROM wallets w`),
          tx: await kit.count('wallet_transactions'),
          audit: await kit.count('audit_logs'),
        };
        expect(await kit.service.runAll()).toEqual([]);
        expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'DISABLED', settlementId: null, credited: 0 });
        await expect(kit.service.runQuarterStrict(Q3, { id: kit.U(900), email: 'a@b.c' })).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_AUTO_CREDIT_DISABLED' } } });
        await new Promise((r) => setTimeout(r, 100));
        expect(await kit.count('dividend_settlements')).toBe(0);
        expect(await kit.count('dividend_settlement_items')).toBe(0);
        expect(await kit.count('wallet_transactions')).toBe(before.tx);
        expect(await kit.count('audit_logs')).toBe(before.audit);
        expect(await kit.ds.query(`SELECT md5(string_agg(w::text, '|' ORDER BY id)) AS h FROM wallets w`)).toEqual(before.wallets);
        expect(kit.ctx.fx.calls).toBe(0);
        expect(kit.ctx.notify.toUser).not.toHaveBeenCalled();
        expect(kit.ctx.notify.toPayoutStaff).not.toHaveBeenCalled();
      }
    });

    it('reads the switch from the database every time, not from a cache: a flip by another process is seen at once', async () => {
      await world([5, 95]);
      expect(await kit.service.isEnabled()).toBe(true);
      await kit.ds.query(`UPDATE system_settings SET value = 'false'::jsonb WHERE key = 'dividendAutoCreditEnabled'`);
      expect(await kit.service.isEnabled()).toBe(false);
      await kit.ds.query(`UPDATE system_settings SET value = '"true"'::jsonb WHERE key = 'dividendAutoCreditEnabled'`);
      expect(await kit.service.isEnabled()).toBe(false); // only a real boolean true arms it
    });

    it('turning it off in the middle of a run stops before the next account and leaves the settlement RUNNING (not FAILED); turning it on continues with the rest only', async () => {
      await world([1, 2, 3, 4]);
      let n = 0;
      kit.service.beforeItem = async () => {
        n += 1;
        if (n === 3) await kit.setSwitch(false);
      };
      const r1 = await kit.service.runQuarter(Q3);
      expect(r1).toMatchObject({ outcome: 'PARTIAL', credited: 2, pending: 2, errors: 0 });
      expect((await settlement()).status).toBe('RUNNING');
      expect(await kit.count('wallet_transactions')).toBe(2);
      // switch still off: a run and the job do nothing at all
      expect(await kit.service.runAll()).toEqual([]);
      expect(await kit.count('wallet_transactions')).toBe(2);
      await kit.setSwitch(true);
      kit.service.beforeItem = null;
      const r2 = await kit.service.runQuarter(Q3);
      expect(r2).toMatchObject({ outcome: 'COMPLETED', credited: 2, pending: 0, snapshotCreated: false });
      expect((await dividendTxs()).length).toBe(4);
    });
  });

  describe('INV-D1 (completion)', () => {
    it('switched off right after the last account was paid: the books are not closed (RUNNING, no completed audit) until it is switched on again', async () => {
      await world([5, 95]);
      kit.service.afterCredit = async (id, em) => {
        const [left] = await em.query(`SELECT COUNT(*)::int AS n FROM dividend_settlement_items WHERE status = 'PENDING' AND id <> $1`, [id]);
        if (left.n === 0) await kit.ds.query(`UPDATE system_settings SET value = 'false'::jsonb WHERE key = 'dividendAutoCreditEnabled'`).catch(() => undefined);
      };
      // the UPDATE above runs on another connection and commits at once: visible to the completion step
      const r = await kit.service.runQuarter(Q3);
      kit.service.afterCredit = null;
      expect(r).toMatchObject({ outcome: 'PARTIAL', credited: 2, pending: 0 });
      expect((await settlement()).status).toBe('RUNNING');
      expect(await kit.auditRows('admin.dividend.settlement.completed', 1)).toBe(0);
      await kit.setSwitch(true);
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'COMPLETED', credited: 0 });
      expect(await dividendTxs()).toHaveLength(2);
    });
  });

  describe('happy path, oracle, reconciliation (INV-D3, D5, D8)', () => {
    it('doc example: 1,000,000 TWD x 10% = 100,000; 5 of 100 slots = 5,000 TWD; wallet credited with the derived points, one DIVIDEND transaction per account', async () => {
      await world([5, 95]);
      const r = await kit.service.runQuarter(Q3);
      expect(r).toMatchObject({ outcome: 'COMPLETED', snapshotCreated: true, credited: 2, skipped: 0, pending: 0, errors: 0 });
      const s = await settlement();
      expect(s).toMatchObject({ status: 'COMPLETED', pool: '10000000', rem: '0', paid: '10000000', item_count: 2, total_slots: 100, tax_bps: 0, fx_rate: KIT_FX, point_usd_value: KIT_PEG });
      expect(s.report_hash).toMatch(/^[0-9a-f]{64}$/);
      const stored = await items();
      expect(
        snapshotHash({
          quarter: Q3,
          poolCents: BigInt(s.pool),
          remainderCents: BigInt(s.rem),
          taxBps: s.tax_bps,
          rateIntervals: s.rate_intervals,
          fxRate: s.fx_rate,
          pointUsdValue: s.point_usd_value,
          items: stored.map((x) => ({ userId: x.user_id, slots: x.slots, amountTwdCents: BigInt(x.cents), points: x.points, status: 'PENDING' as const })),
        }),
      ).toBe(s.report_hash); // the hash really covers the stored figures
      expect(new Date(s.lock_at).toISOString()).toBe('2026-09-30T16:01:00.000Z'); // 00:01 Taipei (UTC+8) of the day after the quarter
      const rows = await items();
      expect(rows.map((x) => [x.slots, x.cents, x.points, x.status])).toEqual([
        [5, '500000', pointsOracle(5000), 'CREDITED'],
        [95, '9500000', pointsOracle(95000), 'CREDITED'],
      ]);
      expect(rows[0].points).toBe('156.00');
      const txs = await dividendTxs();
      expect(txs).toHaveLength(2);
      for (const [i, tx] of txs.entries()) {
        expect(tx).toMatchObject({ reason: 'DIVIDEND', ref_type: 'dividend_settlement_item', ref_id: rows[i].id, amount: rows[i].points });
        expect(rows[i].wallet_tx_id).toBe(tx.id);
        expect(tx.meta).toMatchObject({ currency: 'PTS', quarter: Q3, amountTwdCents: rows[i].cents, fxRateTwdUsd: KIT_FX, pointUsdValue: KIT_PEG });
      }
      const bal = await kit.ds.query(`SELECT user_id, available_balance::text AS a FROM wallets ORDER BY user_id`);
      expect(bal.map((b: { a: string }) => b.a)).toEqual(rows.map((x) => x.points));
    });

    it('the remainder after flooring to whole TWD is its own line: sum(items) + remainder = pool; the company keeps the remainder', async () => {
      // 3 slots of 7 with a pool of 100,000.00 TWD? use a pool that does not divide: 1,000.00 TWD x 10% = 100 TWD = 10000 cents over 7 slots
      await kit.mkOrder('1000.00');
      for (let i = 0; i < 3; i += 1) await kit.addSlots(await kit.mkUser(10 + i), [1, 2, 4][i]);
      await kit.setSwitch(true);
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'COMPLETED' });
      const s = await settlement();
      const rows = await items();
      // floor(10000 x slots / 700) whole TWD: 14, 28, 57 TWD -> 99 TWD = 9900 cents, remainder 100 cents
      expect(rows.map((x) => x.cents)).toEqual(['1400', '2800', '5700']);
      // 14 and 28 TWD are under one point at this rate: SKIPPED_ZERO, kept by the company with the remainder
      expect(rows.map((x) => x.status)).toEqual(['SKIPPED_ZERO', 'SKIPPED_ZERO', 'CREDITED']);
      expect(s).toMatchObject({ pool: '10000', rem: '100', paid: '5700' });
      expect(rows.reduce((a, x) => a + BigInt(x.cents), 0n) + BigInt(s.rem)).toBe(BigInt(s.pool));
      const view = await kit.queries.detail(Q3, { page: 1, pageSize: 10 });
      expect(view.settlement.remainder).toEqual({ cents: '100', amount: '1.00' });
      expect(view.settlement.companyRetained).toEqual({ cents: '4300', amount: '43.00' });
    });

    it('INV-D5/D8: points follow the stored fx rate and peg (a later rate change does not matter), wallets never negative, items CREDITED = DIVIDEND wallet transactions in TWD and points', async () => {
      await world([1, 3, 6, 10, 20]);
      let n = 0;
      kit.service.beforeItem = async () => {
        n += 1;
        if (n === 3) {
          kit.ctx.fx.rate = 0.05; // the market moves after the snapshot
          kit.ctx.peg.value = 1.2;
        }
      };
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'COMPLETED', credited: 5 });
      const rows = await items();
      const twd = rows.map((x) => Number(BigInt(x.cents) / 100n));
      expect(rows.map((x) => x.points)).toEqual(twd.map(pointsOracle));
      const txs = await dividendTxs();
      expect(txs.map((t) => t.amount)).toEqual(rows.map((x) => x.points));
      expect(kit.ctx.fx.calls).toBe(1); // fx read once for the whole quarter
      const [neg] = await kit.ds.query(`SELECT COUNT(*)::int AS n FROM wallets WHERE available_balance < 0 OR frozen_balance < 0`);
      expect(neg.n).toBe(0);
      const [rec] = await kit.ds.query(
        `SELECT COALESCE(SUM(i.amount_twd_cents), 0)::text AS cents, COALESCE(SUM(i.points), 0)::text AS points,
                (SELECT COALESCE(SUM(amount_twd_cents), 0)::text FROM dividend_settlement_items WHERE status = 'CREDITED') AS c2,
                (SELECT COALESCE(SUM(t.amount), 0)::text FROM wallet_transactions t JOIN dividend_settlement_items i2 ON i2.id = t.ref_id AND t.ref_type = 'dividend_settlement_item' WHERE t.reason = 'DIVIDEND') AS tx_points
           FROM dividend_settlement_items i WHERE i.status = 'CREDITED'`,
      );
      expect(rec.points).toBe(rec.tx_points);
      expect(rec.cents).toBe((await settlement()).paid);
    });

    it('a balance that already exists is added to, and the transaction records the balance after', async () => {
      await world([5, 95]);
      await kit.ds.query(`UPDATE wallets SET available_balance = 10.00 WHERE user_id = $1`, [kit.U(10)]);
      await kit.service.runQuarter(Q3);
      const [w] = await kit.ds.query(`SELECT available_balance::text AS a FROM wallets WHERE user_id = $1`, [kit.U(10)]);
      expect(w.a).toBe((10 + Number(pointsOracle(5000))).toFixed(2));
      const [t] = await dividendTxs();
      const [after] = await kit.ds.query(`SELECT available_after::text AS a FROM wallet_transactions WHERE id = $1`, [t.id]);
      expect(after.a).toBe(w.a);
    });

    it('a quarter nobody holds a slot in settles with 0 items and a 0 pool (no credit); a quarter with no sales is 0 too', async () => {
      await kit.mkOrder('1000000.00');
      await kit.setSwitch(true);
      await kit.mkUser(10);
      await kit.addSlots(kit.U(10), 0);
      const r = await kit.service.runQuarter(Q3);
      expect(r).toMatchObject({ outcome: 'COMPLETED', credited: 0 });
      expect(await settlement()).toMatchObject({ pool: '0', rem: '0', paid: '0', item_count: 0 });
      expect(await kit.count('wallet_transactions')).toBe(0);
    });

    it('tax-inclusive base: a quarter locked while taxEnabled was on uses the rate as of the lock, frozen into the settlement', async () => {
      await world([10]);
      await kit.ds.query(`INSERT INTO system_settings (key, value) VALUES ('taxEnabled', 'true'::jsonb), ('taxRatePercent', '5'::jsonb)`);
      await kit.ds.query(`ALTER TABLE system_settings_history DISABLE TRIGGER trg_system_settings_history_append_only`);
      await kit.ds.query(
        `INSERT INTO system_settings_history (key, old_value, new_value, reason, at) VALUES ('taxEnabled', 'false'::jsonb, 'true'::jsonb, 't', '2026-01-01T00:00:00Z'), ('taxRatePercent', '0'::jsonb, '5'::jsonb, 't', '2026-01-01T00:00:00Z')`,
      );
      await kit.ds.query(`ALTER TABLE system_settings_history ENABLE TRIGGER trg_system_settings_history_append_only`);
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'COMPLETED' });
      const s = await settlement();
      expect(s.tax_bps).toBe(500);
      // base = floor(100,000,000 x 10000 / 10500) = 95,238,095 cents; pool = floor(base x 1000 / 10000) = 9,523,809
      expect(s.pool).toBe('9523809');
      const rows = await items();
      expect(rows[0].cents).toBe('9523800'); // floor to whole TWD
      expect(s.rem).toBe('9');
    });
  });

  describe('INV-D2: never paid twice', () => {
    it('a second run of a COMPLETED quarter is SKIPPED (ALREADY_COMPLETED) and credits nothing', async () => {
      await world([5, 95]);
      await kit.service.runQuarter(Q3);
      const tx = await kit.count('wallet_transactions');
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'ALREADY_COMPLETED', credited: 0, snapshotCreated: false });
      expect(await kit.service.runAll()).toEqual([]); // finished quarters are not even looked at
      expect(await kit.count('wallet_transactions')).toBe(tx);
    });

    it('several application instances run the same quarter at the same time: one snapshot, exactly one credit per account', async () => {
      await world([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
      const others = [await kit.sibling(), await kit.sibling(), await kit.sibling()];
      try {
        const all = [kit, ...others, kit, ...others];
        const results = await Promise.all(all.map((s) => s.service.runQuarter(Q3)));
        expect(await kit.count('dividend_settlements')).toBe(1);
        const rows = await items();
        expect(rows).toHaveLength(12);
        expect(rows.every((r) => r.status === 'CREDITED')).toBe(true);
        expect(results.reduce((a, r) => a + r.credited, 0)).toBe(12);
        expect(results.filter((r) => r.snapshotCreated)).toHaveLength(1);
        const txs = await dividendTxs();
        expect(txs).toHaveLength(12);
        expect(new Set(txs.map((t) => t.ref_id)).size).toBe(12);
        expect(new Set(txs.map((t) => t.user_id)).size).toBe(12);
        expect((await settlement()).status).toBe('COMPLETED');
        // the hourly job of every instance at once, after the fact: nothing more
        await Promise.all(all.map((s) => s.service.runAll()));
        expect(await kit.count('wallet_transactions')).toBe(12);
      } finally {
        for (const o of others) await o.close();
      }
    });

    it('instances racing from the very first moment pay a quarter whose snapshot is created by whoever wins the lock, and the loser never uses its own numbers', async () => {
      await world([3, 7]);
      const other = await kit.sibling();
      try {
        // the loser computes its report BEFORE the winner's snapshot exists and would store different figures
        const real = await kit.report.report(Q3);
        const spy = jest.spyOn(other.report, 'report').mockResolvedValue({ ...real, totals: { ...real.totals, poolCents: real.totals.poolCents } } as never);
        await kit.mkOrder('500000.00'); // sales that arrive after the loser looked: a later snapshot would be bigger
        await kit.service.runQuarter(Q3); // winner: sees the new order
        const frozen = await items();
        const r = await other.service.runQuarter(Q3);
        expect(r.snapshotCreated).toBe(false);
        expect(await items()).toEqual(frozen);
        expect(spy).not.toHaveBeenCalled(); // an existing snapshot is read back, no report is computed
      } finally {
        await other.close();
      }
    });
  });

  describe('INV-D4: the snapshot is frozen', () => {
    it('orders, refunds, slots, tax and the fx market that change after the snapshot do not change what is paid', async () => {
      await world([5, 20, 75]);
      let n = 0;
      kit.service.beforeItem = async () => {
        n += 1;
        if (n === 2) await kit.setSwitch(false); // stop after the first account: the snapshot exists, most is unpaid
      };
      await kit.service.runQuarter(Q3);
      kit.service.beforeItem = null;
      const frozen = await items();
      const s0 = await settlement();
      // the world moves: a full refund, more sales, new slot holders, tax on, a new fx rate
      await kit.ds.query(`UPDATE orders SET status = 'REFUNDED'`);
      await kit.mkOrder('9000000.00');
      await kit.addSlots(await kit.mkUser(40), 500);
      await kit.addSlots(kit.U(10), 50, Q3);
      await kit.ds.query(`INSERT INTO system_settings (key, value) VALUES ('taxEnabled', 'true'::jsonb), ('taxRatePercent', '5'::jsonb)`);
      kit.ctx.fx.rate = 0.9;
      kit.ctx.peg.value = 2;
      const live = await kit.report.report(Q3);
      expect(live.totals.poolCents).not.toBe(Number(s0.pool)); // the live report really moved
      await kit.setSwitch(true);
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'COMPLETED', snapshotCreated: false });
      const after = await items();
      expect(after.map((x) => [x.user_id, x.slots, x.cents, x.points])).toEqual(frozen.map((x) => [x.user_id, x.slots, x.cents, x.points]));
      const s1 = await settlement();
      expect([s1.pool, s1.rem, s1.report_hash, s1.tax_bps, s1.fx_rate, s1.point_usd_value]).toEqual([s0.pool, s0.rem, s0.report_hash, s0.tax_bps, s0.fx_rate, s0.point_usd_value]);
      expect((await dividendTxs()).map((t) => t.amount)).toEqual(frozen.map((x) => x.points));
      expect(after.find((x) => x.user_id === kit.U(40))).toBeUndefined(); // the late slot holder is not in the frozen quarter
    });
  });

  describe('INV-D6: a crash between the wallet credit and the item update', () => {
    it('an exception there rolls the whole account back: no wallet transaction, balance unchanged, item PENDING; the rerun pays it once', async () => {
      await world([1, 2, 3]);
      const target = kit.U(11);
      let boom = true;
      kit.service.afterCredit = async (id, em) => {
        const [i] = await em.query(`SELECT user_id FROM dividend_settlement_items WHERE id = $1`, [id]);
        if (i.user_id === target && boom) throw new Error('injected crash after credit');
      };
      const r1 = await kit.service.runQuarter(Q3);
      expect(r1).toMatchObject({ outcome: 'PARTIAL', credited: 2, errors: 1, pending: 1 });
      const stuck = (await items()).find((x) => x.user_id === target)!;
      expect(stuck).toMatchObject({ status: 'PENDING', wallet_tx_id: null });
      expect(await dividendTxs()).toHaveLength(2);
      const [w] = await kit.ds.query(`SELECT available_balance::text AS a FROM wallets WHERE user_id = $1`, [target]);
      expect(w.a).toBe('0.00');
      expect((await settlement()).status).toBe('RUNNING');
      boom = false;
      const r2 = await kit.service.runQuarter(Q3);
      expect(r2).toMatchObject({ outcome: 'COMPLETED', credited: 1, errors: 0 });
      const txs = await dividendTxs();
      expect(txs).toHaveLength(3);
      expect(new Set(txs.map((t) => t.ref_id)).size).toBe(3);
    });

    it('a REAL crash (the database connection is killed between the credit and the item update) loses nothing and pays nothing twice', async () => {
      await world([1, 2, 3, 4]);
      const target = kit.U(12);
      let killed = false;
      kit.service.afterCredit = async (id, em) => {
        const [i] = await em.query(`SELECT user_id FROM dividend_settlement_items WHERE id = $1`, [id]);
        if (i.user_id === target && !killed) {
          killed = true;
          await em.query('SELECT pg_terminate_backend(pg_backend_pid())');
        }
      };
      const r1 = await kit.service.runQuarter(Q3);
      expect(killed).toBe(true);
      expect(r1.errors).toBe(1);
      expect(r1.credited).toBe(3);
      expect((await items()).find((x) => x.user_id === target)).toMatchObject({ status: 'PENDING', wallet_tx_id: null });
      expect(await dividendTxs()).toHaveLength(3);
      kit.service.afterCredit = null;
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'COMPLETED', credited: 1 });
      const txs = await dividendTxs();
      expect(txs).toHaveLength(4);
      expect(new Set(txs.map((t) => t.user_id)).size).toBe(4);
      const rows = await items();
      expect(rows.every((r) => r.status === 'CREDITED' && r.wallet_tx_id)).toBe(true);
      expect(new Set(rows.map((r) => r.wallet_tx_id)).size).toBe(4);
    });

    it('two instances on the same account at once (one slowed inside its transaction): the second waits and then finds nothing to claim', async () => {
      await world([1, 1]);
      const other = await kit.sibling();
      try {
        let release: () => void = () => undefined;
        const gate = new Promise<void>((res) => {
          release = res;
        });
        kit.service.afterCredit = async () => {
          await gate; // holds the wallet and the item row
        };
        const slow = kit.service.runQuarter(Q3);
        await new Promise((r) => setTimeout(r, 300));
        const fast = other.service.runQuarter(Q3);
        await new Promise((r) => setTimeout(r, 300));
        release();
        const [a, b] = await Promise.all([slow, fast]);
        expect(a.credited + b.credited).toBe(2);
        expect(await dividendTxs()).toHaveLength(2);
      } finally {
        await other.close();
      }
    });
  });

  describe('INV-D7: an unlocked quarter is never paid', () => {
    it('quarter still inside its edit window: NOT_LOCKED from the job, the run and the strict route; no row anywhere', async () => {
      await world([5, 95]);
      await kit.setXX(100);
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'NOT_LOCKED' });
      expect(await kit.service.runAll()).toEqual([]);
      await expect(kit.service.runQuarterStrict(Q3, { id: kit.U(900), email: 'a@b.c' })).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_QUARTER_NOT_LOCKED' } } });
      expect(await kit.service.runQuarter('2026Q4')).toMatchObject({ outcome: 'NOT_LOCKED' }); // the current quarter
      expect(await kit.service.runQuarter('2099Q1')).toMatchObject({ outcome: 'NOT_LOCKED' });
      expect(await kit.count('dividend_settlements')).toBe(0);
      expect(await kit.count('dividend_settlement_items')).toBe(0);
      expect(await kit.count('wallet_transactions')).toBe(0);
    });

    it('if the report disagrees with the lock check (it says unlocked) nothing is written', async () => {
      await world([5, 95]);
      const real = await kit.report.report(Q3);
      const spy = jest.spyOn(kit.report, 'report').mockResolvedValue({ ...real, locked: false } as never);
      await expect(kit.service.runQuarter(Q3)).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_QUARTER_NOT_LOCKED' } } });
      spy.mockRestore();
      expect(await kit.count('dividend_settlements')).toBe(0);
      expect(await kit.count('wallet_transactions')).toBe(0);
    });

    it('a malformed quarter is a 400, not a query', async () => {
      await kit.setSwitch(true);
      for (const q of ['2026Q5', '26Q1', "2026Q1'; DROP TABLE users;--", '']) {
        await expect(kit.service.runQuarter(q)).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_INPUT_INVALID' } } });
      }
    });
  });

  describe('accounts that cannot be paid, and zero shares', () => {
    it('deleted, pending-activation and wallet-less accounts are SKIPPED_NO_WALLET with the reason; a LOCKED account is still credited; the company keeps the skipped shares', async () => {
      await kit.mkOrder('1000000.00');
      const specs: Array<[number, string, boolean]> = [
        [10, 'ACTIVE', true],
        [11, 'DELETED', true],
        [12, 'PENDING_ACTIVATION', true],
        [13, 'ACTIVE', false],
        [14, 'LOCKED', true],
      ];
      for (const [n, status, w] of specs) await kit.addSlots(await kit.mkUser(n, status, w), 20);
      await kit.setSwitch(true);
      const r = await kit.service.runQuarter(Q3);
      expect(r).toMatchObject({ outcome: 'COMPLETED', credited: 2, skipped: 3, pending: 0 });
      const rows = await items();
      const by = Object.fromEntries(rows.map((x) => [x.user_id, x]));
      expect(by[kit.U(10)].status).toBe('CREDITED');
      expect(by[kit.U(14)].status).toBe('CREDITED');
      expect(by[kit.U(11)]).toMatchObject({ status: 'SKIPPED_NO_WALLET', meta: { reason: 'DELETED' }, wallet_tx_id: null });
      expect(by[kit.U(12)]).toMatchObject({ status: 'SKIPPED_NO_WALLET', meta: { reason: 'PENDING_ACTIVATION' } });
      expect(by[kit.U(13)]).toMatchObject({ status: 'SKIPPED_NO_WALLET', meta: { reason: 'NO_WALLET' } });
      expect(await kit.ds.query(`SELECT 1 FROM wallets WHERE user_id = $1`, [kit.U(13)])).toEqual([]); // credit() would have created one
      const s = await settlement();
      expect(s.paid).toBe('4000000'); // 2 x 20,000 TWD
      const view = await kit.queries.detail(Q3, { page: 1, pageSize: 50 });
      expect(view.settlement.companyRetained).toEqual({ cents: '6000000', amount: '60000.00' });
      expect(view.settlement.counts).toEqual({ pending: 0, credited: 2, skippedZero: 0, skippedNoWallet: 3, failing: 0 });
      expect(await kit.auditRows('admin.dividend.settlement.item_skipped', 3)).toBe(3);
    });

    it('a share of 0 TWD is SKIPPED_ZERO from the start (a line, no credit); sum + remainder = pool still holds', async () => {
      await kit.mkOrder('1000.00'); // pool = 100 TWD = 10000 cents
      await kit.addSlots(await kit.mkUser(10), 1);
      await kit.addSlots(await kit.mkUser(11), 1000);
      await kit.setSwitch(true);
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'COMPLETED', credited: 1, skipped: 0 });
      const rows = await items();
      expect(rows.map((x) => [x.slots, x.cents, x.status])).toEqual([
        [1, '0', 'SKIPPED_ZERO'],
        [1000, '9900', 'CREDITED'],
      ]);
      const s = await settlement();
      expect(s).toMatchObject({ pool: '10000', rem: '100' });
      expect(await dividendTxs()).toHaveLength(1);
    });

    it('points that round to 0.00 are never credited (a 0.00 transaction would claim a payment that moved nothing)', async () => {
      await world([1]);
      kit.ctx.fx.rate = 0.000000001;
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'COMPLETED', credited: 0 });
      expect((await items())[0]).toMatchObject({ status: 'SKIPPED_ZERO', points: '0.00' });
      expect(await kit.count('wallet_transactions')).toBe(0);
    });
  });

  describe('FAILED is terminal and loud', () => {
    it('items that no longer add up to the pool: FAILED before any credit, admin alert once, never retried by the job or the route', async () => {
      await world([5, 95]);
      let n = 0;
      kit.service.beforeItem = async () => {
        n += 1;
        if (n === 2) await kit.setSwitch(false);
      };
      await kit.service.runQuarter(Q3); // snapshot + one account, then stop
      kit.service.beforeItem = null;
      await kit.ds.query(`ALTER TABLE dividend_settlement_items DISABLE TRIGGER USER`);
      await kit.ds.query(`UPDATE dividend_settlement_items SET amount_twd_cents = amount_twd_cents + 100 WHERE status = 'PENDING'`); // corruption
      await kit.ds.query(`ALTER TABLE dividend_settlement_items ENABLE TRIGGER USER`);
      await kit.setSwitch(true);
      const before = await kit.count('wallet_transactions');
      const r = await kit.service.runQuarter(Q3);
      expect(r).toMatchObject({ outcome: 'FAILED', credited: 0 });
      expect(await kit.count('wallet_transactions')).toBe(before);
      const s = await settlement();
      expect(s.status).toBe('FAILED');
      expect(s.meta.failedReason).toMatch(/do not equal the pool/);
      expect(kit.ctx.notify.toPayoutStaff).toHaveBeenCalledTimes(1);
      expect(kit.ctx.notify.toPayoutStaff.mock.calls[0][2]).toBe(NotificationType.DIVIDEND_SETTLEMENT_FAILED);
      expect(await kit.auditRows('admin.dividend.settlement.failed')).toBe(1);
      // terminal
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'FAILED', credited: 0 });
      expect(await kit.service.runAll()).toEqual([]);
      await expect(kit.service.runQuarterStrict(Q3, { id: kit.U(900), email: 'a@b.c' })).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_SETTLEMENT_FAILED' } } });
      expect(kit.ctx.notify.toPayoutStaff).toHaveBeenCalledTimes(1);
      expect(await kit.count('wallet_transactions')).toBe(before);
    });

    it('books corrupted between the last credit and the closing step: FAILED at completion (not COMPLETED, not an exception), alert sent once', async () => {
      await world([5, 95]);
      kit.service.afterCredit = async (id, em) => {
        const [left] = await em.query(`SELECT COUNT(*)::int AS n FROM dividend_settlement_items WHERE status = 'PENDING' AND id <> $1`, [id]);
        if (left.n !== 0) return;
        // another session (triggers bypassed, as a DBA fixing data by hand would) bumps an already paid line by one TWD
        const qr = kit.ds.createQueryRunner();
        await qr.connect();
        try {
          await qr.query(`SET session_replication_role = replica`);
          await qr.query(`UPDATE dividend_settlement_items SET amount_twd_cents = amount_twd_cents + 100 WHERE status = 'CREDITED'`);
        } finally {
          await qr.query(`RESET session_replication_role`);
          await qr.release();
        }
      };
      const r = await kit.service.runQuarter(Q3);
      kit.service.afterCredit = null;
      expect(r).toMatchObject({ outcome: 'FAILED', credited: 2, pending: 0 });
      const s = await settlement();
      expect(s.status).toBe('FAILED');
      expect(s.meta.failedReason).toMatch(/at completion/);
      expect(kit.ctx.notify.toPayoutStaff).toHaveBeenCalledTimes(1);
      expect(await kit.service.runAll()).toEqual([]);
    });

    it('a report that does not balance is recorded as FAILED with no items and nothing is credited', async () => {
      await world([5, 95]);
      const real = await kit.report.report(Q3);
      jest.spyOn(kit.report, 'report').mockResolvedValue({ ...real, remainder: { ...real.remainder, cents: real.remainder.cents + 7 } } as never);
      const r = await kit.service.runQuarter(Q3);
      jest.restoreAllMocks();
      expect(r).toMatchObject({ outcome: 'FAILED', snapshotCreated: true, credited: 0 });
      expect(await settlement()).toMatchObject({ status: 'FAILED', item_count: 0 });
      expect(await kit.count('dividend_settlement_items')).toBe(0);
      expect(await kit.count('wallet_transactions')).toBe(0);
      expect(kit.ctx.notify.toPayoutStaff).toHaveBeenCalledTimes(1);
    });
  });

  describe('the hourly scan', () => {
    it('settles every locked unfinished quarter from the first slot quarter on, oldest first, and skips the current one', async () => {
      await kit.mkUser(10);
      await kit.addSlots(kit.U(10), 4, '2026Q1');
      await kit.mkOrder('1000.00', { eligibleAt: '2026-02-10T04:00:00.000Z' });
      await kit.mkOrder('2000.00', { eligibleAt: '2026-05-10T04:00:00.000Z' });
      await kit.mkOrder('3000.00'); // Q3
      await kit.mkOrder('4000.00', { eligibleAt: '2026-11-10T04:00:00.000Z' }); // Q4 = current, not locked
      await kit.setSwitch(true);
      expect(await kit.service.candidateQuarters()).toEqual(['2026Q1', '2026Q2', '2026Q3', '2026Q4']);
      const out = await kit.service.runAll();
      expect(out.map((r) => [r.quarter, r.outcome])).toEqual([
        ['2026Q1', 'COMPLETED'],
        ['2026Q2', 'COMPLETED'],
        ['2026Q3', 'COMPLETED'],
      ]);
      const rows = await kit.ds.query(`SELECT quarter, pool_cents::text AS p FROM dividend_settlements ORDER BY created_at, quarter`);
      expect(rows.map((r: { quarter: string; p: string }) => [r.quarter, r.p])).toEqual([['2026Q1', '10000'], ['2026Q2', '20000'], ['2026Q3', '30000']]);
      expect(await kit.service.candidateQuarters()).toEqual(['2026Q4']);
      expect(await kit.count('wallet_transactions')).toBe(3);
    });

    it('nothing before the first slot entry is touched; no slot entries at all = nothing to do', async () => {
      await kit.setSwitch(true);
      expect(await kit.service.candidateQuarters()).toEqual([]);
      expect(await kit.service.runAll()).toEqual([]);
      await kit.addSlots(await kit.mkUser(10), 1, '2026Q3');
      expect(await kit.service.candidateQuarters()).toEqual(['2026Q3', '2026Q4']);
    });

    it('a quarter that throws does not stop the next ones (the error is audited)', async () => {
      await kit.addSlots(await kit.mkUser(10), 1, '2026Q2');
      await kit.mkOrder('1000.00', { eligibleAt: '2026-05-10T04:00:00.000Z' });
      await kit.mkOrder('3000.00');
      await kit.setSwitch(true);
      const orig = kit.report.report.bind(kit.report);
      const spy = jest.spyOn(kit.report, 'report').mockImplementation(async (q: string) => {
        if (q === '2026Q2') throw new Error('report blew up');
        return orig(q);
      });
      const out = await kit.service.runAll();
      spy.mockRestore();
      expect(out.map((r) => r.quarter)).toEqual(['2026Q3']);
      expect(await kit.count('dividend_settlements')).toBe(1);
      expect(await kit.auditRows('admin.dividend.settlement.run')).toBeGreaterThanOrEqual(1);
    });
  });

  describe('audit and notification', () => {
    it('writes start, item_credited per account, run and completed to audit_logs, and tells each owner once', async () => {
      await world([5, 95]);
      await kit.service.runQuarter(Q3, { id: kit.U(900), email: 'root@example.com' });
      expect(await kit.auditRows('admin.dividend.settlement.start')).toBe(1);
      expect(await kit.auditRows('admin.dividend.settlement.item_credited', 2)).toBe(2);
      expect(await kit.auditRows('admin.dividend.settlement.completed')).toBe(1);
      expect(await kit.auditRows('admin.dividend.settlement.run')).toBe(1);
      const [run] = await kit.ds.query(`SELECT actor_id, meta FROM audit_logs WHERE action = 'admin.dividend.settlement.run'`);
      expect(run.actor_id).toBe(kit.U(900));
      expect(run.meta).toMatchObject({ trigger: 'manual', outcome: 'COMPLETED', credited: 2 });
      expect(kit.ctx.notify.toUser).toHaveBeenCalledTimes(2);
      const call = kit.ctx.notify.toUser.mock.calls.find((c) => c[0] === kit.U(10))!;
      expect(call[3]).toBe(NotificationType.DIVIDEND_CREDITED);
      expect(call[4]).toMatchObject({ quarter: Q3, amountTwd: '5000.00', points: '156.00' });
    });

    it('a notification that throws never undoes or blocks a payment', async () => {
      await world([5, 95]);
      kit.ctx.notify.toUser.mockRejectedValue(new Error('notification service down'));
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'COMPLETED', credited: 2, errors: 0 });
      expect(await dividendTxs()).toHaveLength(2);
      kit.ctx.notify.toUser.mockResolvedValue(undefined);
    });
  });
});
