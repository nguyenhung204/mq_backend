import 'reflect-metadata';
import { NotificationType } from '../../common/constants/notification-type';
import { DividendSettlementKit, openDividendSettlementDb, Q3, KIT_NOW } from '../../common/testing/dividend-settlement-kit';
import { MAX_ITEM_ATTEMPTS } from './dividend-settlement.service';

/** C5 fix round 2 (lead): stuck items, arming audit, fx refusal, audit actors, insert guards, wallet-side unique index. */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('C5 fix round 2 on real Postgres', () => {
  jest.setTimeout(180000);
  let kit: DividendSettlementKit;
  const admin = { id: '00000000-0000-4000-8000-000000000900', email: 'root@example.com' };
  beforeAll(async () => {
    kit = await openDividendSettlementDb('t_c5_r2');
  });
  afterAll(async () => {
    await kit.close();
  });
  beforeEach(async () => {
    await kit.cleanSlate();
  });
  async function world(slots: number[] = [5, 95]) {
    await kit.mkOrder('1000000.00');
    for (let i = 0; i < slots.length; i += 1) await kit.addSlots(await kit.mkUser(10 + i), slots[i]);
    await kit.setSwitch(true);
  }
  const settlement = async () => (await kit.ds.query(`SELECT status, meta FROM dividend_settlements WHERE quarter = $1`, [Q3]))[0];
  const auditOf = (action: string) => kit.ds.query(`SELECT actor_id, actor_email, outcome, reason, meta FROM audit_logs WHERE action = $1 ORDER BY ts`, [action]);

  describe('an item that keeps failing (item 1)', () => {
    it('counts the failed runs per item with the last error, alerts the admins ONCE at the limit, stays RUNNING, and a fix resumes it', async () => {
      await world([1, 2, 3]);
      const target = kit.U(11);
      let boom = true;
      kit.service.afterCredit = async (id, em) => {
        const [i] = await em.query(`SELECT user_id FROM dividend_settlement_items WHERE id = $1`, [id]);
        if (boom && i.user_id === target) throw new Error('wallet frozen by a bug');
      };
      for (let run = 1; run <= MAX_ITEM_ATTEMPTS + 2; run += 1) {
        const r = await kit.service.runQuarter(Q3);
        expect(r).toMatchObject({ outcome: 'PARTIAL', errors: 1, pending: 1 });
        const [it] = await kit.ds.query(`SELECT attempts, last_error, last_attempt_at FROM dividend_settlement_items WHERE user_id = $1`, [target]);
        expect(it.attempts).toBe(run);
        expect(it.last_error).toBe('wallet frozen by a bug');
        expect(it.last_attempt_at).not.toBeNull();
        const alerts = kit.ctx.notify.toPayoutStaff.mock.calls.length;
        expect(alerts).toBe(run >= MAX_ITEM_ATTEMPTS ? 1 : 0); // exactly one alert, raised at the limit, never repeated
      }
      expect(kit.ctx.notify.toPayoutStaff.mock.calls[0][2]).toBe(NotificationType.DIVIDEND_SETTLEMENT_BLOCKED);
      expect(kit.ctx.notify.toPayoutStaff.mock.calls[0][3]).toMatchObject({ quarter: Q3, reason: 'ITEM_STUCK' });
      expect(await kit.auditRows('admin.dividend.settlement.blocked')).toBe(1);
      const s = await settlement();
      expect(s.status).toBe('RUNNING'); // not FAILED: a fix resumes it
      expect(s.meta.stuckAlertedAt).toBeTruthy();
      // the admin contract shows it
      const view = await kit.queries.detail(Q3, { page: 1, pageSize: 10 }, 'PENDING');
      expect(view.items[0]).toMatchObject({ userId: target, attempts: MAX_ITEM_ATTEMPTS + 2, lastError: 'wallet frozen by a bug', status: 'PENDING' });
      expect(view.settlement.counts).toMatchObject({ pending: 1, credited: 2, failing: 1 });
      // the cause is fixed: the next run pays it and closes the quarter; the other two were paid once
      boom = false;
      kit.service.afterCredit = null;
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'COMPLETED', credited: 1, errors: 0 });
      expect(await kit.ds.query(`SELECT COUNT(*)::int AS n FROM wallet_transactions WHERE reason = 'DIVIDEND'`)).toEqual([{ n: 3 }]);
    });

    it('failures below the limit alert nobody; the failure counter is not touched by an item that succeeds', async () => {
      await world([1, 2]);
      let once = true;
      kit.service.afterCredit = async () => {
        if (once) {
          once = false;
          throw new Error('transient');
        }
      };
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'PARTIAL', errors: 1 });
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'COMPLETED' });
      const rows = await kit.ds.query(`SELECT attempts, status FROM dividend_settlement_items ORDER BY attempts DESC`);
      expect(rows).toEqual([{ attempts: 1, status: 'CREDITED' }, { attempts: 0, status: 'CREDITED' }]);
      expect(kit.ctx.notify.toPayoutStaff).not.toHaveBeenCalled();
    });
  });

  describe('arming and disarming leave an audit row (item 2)', () => {
    const settings = (key: string, value: unknown) => kit.settings.set({ id: admin.id, email: admin.email } as never, key, value, 'test change');
    it('armed when a change leaves switch ON + first quarter set (actor, first quarter, quarters that become eligible); disarmed when it stops being armed; nothing otherwise', async () => {
      await kit.mkOrder('1000.00', { eligibleAt: '2026-05-10T04:00:00.000Z' });
      await kit.mkOrder('3000.00');
      await kit.addSlots(await kit.mkUser(10), 4, '2026Q1');
      await kit.setFrom(null);
      await kit.setSwitch(false);
      await settings('dividendAutoCreditFromQuarter', 20263); // first quarter set, switch still off: not armed
      await settings('dividendAutoCreditEnabled', false); // no-op
      await new Promise((r) => setTimeout(r, 100));
      expect(await auditOf('admin.dividend.settlement.armed')).toHaveLength(0);
      await settings('dividendAutoCreditEnabled', true); // ARMED
      expect(await kit.auditRows('admin.dividend.settlement.armed', 1)).toBe(1);
      const [a1] = await auditOf('admin.dividend.settlement.armed');
      expect(a1.actor_id).toBe(admin.id);
      expect(a1.actor_email).toBe(admin.email);
      expect(a1.meta).toMatchObject({ changedSetting: 'dividendAutoCreditEnabled', enabled: true, fromQuarter: '2026Q3', eligibleQuarters: ['2026Q3'] });
      await settings('dividendAutoCreditFromQuarter', 20262); // still armed, more quarters become eligible: audited again
      expect(await kit.auditRows('admin.dividend.settlement.armed', 2)).toBe(2);
      const armed = await auditOf('admin.dividend.settlement.armed');
      expect(armed[1].meta).toMatchObject({ changedSetting: 'dividendAutoCreditFromQuarter', fromQuarter: '2026Q2', previousFromQuarter: '2026Q3', eligibleQuarters: ['2026Q2', '2026Q3'] });
      await settings('dividendAutoCreditFromQuarter', null); // disarmed by clearing the first quarter
      expect(await kit.auditRows('admin.dividend.settlement.disarmed', 1)).toBe(1);
      await settings('dividendAutoCreditEnabled', false); // already not armed: no row
      await new Promise((r) => setTimeout(r, 100));
      expect(await auditOf('admin.dividend.settlement.disarmed')).toHaveLength(1);
      expect(await auditOf('admin.dividend.settlement.armed')).toHaveLength(2);
      await settings('dividendAutoCreditFromQuarter', 20263);
      await settings('dividendAutoCreditEnabled', true);
      await settings('dividendAutoCreditEnabled', false); // disarmed by the switch
      expect(await kit.auditRows('admin.dividend.settlement.disarmed', 2)).toBe(2);
      expect((await auditOf('admin.dividend.settlement.disarmed'))[1].meta).toMatchObject({ changedSetting: 'dividendAutoCreditEnabled', enabled: false });
    });

    it('a failing listener can never fail or undo the settings write', async () => {
      kit.events.on('settings.changed', (() => {
        throw new Error('listener down');
      }) as never);
      const r = await settings('dividendAutoCreditFromQuarter', 20264);
      expect(r.changed).toBe(true);
      expect(await kit.service.autoCreditState()).toMatchObject({ fromQuarterCode: 20264 });
      kit.events.removeAllListeners('settings.changed');
      kit.events.on('settings.changed', ((e: never) => kit.arming.onSettingChanged(e)) as never);
    });
  });

  describe('an unusable fx rate refuses the snapshot (item 3)', () => {
    const DAY = 86_400_000;
    it.each([
      ['stale (8 days)', () => (kit.ctx.fx.asOf = new Date(KIT_NOW.getTime() - 8 * DAY)), 'STALE'],
      ['stale by one millisecond over the limit', () => (kit.ctx.fx.asOf = new Date(KIT_NOW.getTime() - 7 * DAY - 1)), 'STALE'],
      ['rate zero', () => (kit.ctx.fx.rate = 0), 'MISSING_OR_INVALID'],
      ['rate NaN', () => (kit.ctx.fx.rate = Number.NaN), 'MISSING_OR_INVALID'],
      ['rate negative', () => (kit.ctx.fx.rate = -0.03), 'MISSING_OR_INVALID'],
      ['no rate row at all (epoch)', () => (kit.ctx.fx.asOf = new Date(0)), 'MISSING_OR_INVALID'],
    ])('%s: no snapshot, no row, no wallet tx; audited and the admins alerted', async (_n, arrange, reason) => {
      await world();
      arrange();
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'FX_REFUSED', settlementId: null, credited: 0 });
      expect(await kit.count('dividend_settlements')).toBe(0);
      expect(await kit.count('dividend_settlement_items')).toBe(0);
      expect(await kit.count('wallet_transactions')).toBe(0);
      expect(await kit.auditRows('admin.dividend.settlement.fx_refused')).toBe(1);
      expect((await auditOf('admin.dividend.settlement.fx_refused'))[0]).toMatchObject({ outcome: 'denied', reason });
      expect(kit.ctx.notify.toPayoutStaff).toHaveBeenCalledTimes(1);
      expect(kit.ctx.notify.toPayoutStaff.mock.calls[0][2]).toBe(NotificationType.DIVIDEND_SETTLEMENT_BLOCKED);
    });

    it('exactly 7 days old is still fine; a missing rate source (the rate service throws) is refused too', async () => {
      await world();
      kit.ctx.fx.asOf = new Date(KIT_NOW.getTime() - 7 * DAY);
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'COMPLETED' });
      await kit.cleanSlate();
      await world();
      const spy = jest.spyOn((kit.service as unknown as { fx: { getLatestRates: () => Promise<unknown> } }).fx, 'getLatestRates').mockRejectedValue(new Error('Missing FX rate for USD'));
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'FX_REFUSED' });
      spy.mockRestore();
      expect(await kit.count('dividend_settlements')).toBe(0);
    });

    it('the alert is raised once per quarter per day (hourly retries stay quiet), again the next day; the cron stops at the first refusal; the run route is a 409', async () => {
      await world();
      kit.ctx.fx.asOf = new Date(KIT_NOW.getTime() - 9 * DAY);
      expect(await kit.service.runAll()).toEqual([]);
      expect(await kit.auditRows('admin.dividend.settlement.fx_refused', 1)).toBe(1);
      for (let i = 0; i < 3; i += 1) expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'FX_REFUSED' });
      expect(kit.ctx.notify.toPayoutStaff).toHaveBeenCalledTimes(1);
      expect(await auditOf('admin.dividend.settlement.fx_refused')).toHaveLength(1);
      // "next day": the first row is now older than today's Asia/Taipei midnight
      await kit.ds.query(`UPDATE audit_logs SET ts = $1 WHERE action = 'admin.dividend.settlement.fx_refused'`, [new Date(KIT_NOW.getTime() - 2 * DAY)]);
      await kit.service.runQuarter(Q3);
      expect(kit.ctx.notify.toPayoutStaff).toHaveBeenCalledTimes(2);
      await expect(kit.service.runQuarterStrict(Q3, admin)).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_FX_RATE_UNUSABLE' } } });
      expect(await kit.count('dividend_settlements')).toBe(0);
      // a fresh rate and the next run settles it
      kit.ctx.fx.asOf = null;
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'COMPLETED' });
    });
  });

  describe('audit actors and refused manual runs (item 4)', () => {
    it('the cron writes SYSTEM as the actor on start / item / completed / run rows; the run route writes the user', async () => {
      await world([1, 2]);
      await kit.service.runAll();
      for (const action of ['admin.dividend.settlement.start', 'admin.dividend.settlement.item_credited', 'admin.dividend.settlement.completed', 'admin.dividend.settlement.run']) {
        await kit.auditRows(action);
        const rows = await auditOf(action);
        expect(rows.length).toBeGreaterThan(0);
        for (const r of rows) expect({ action, id: r.actor_id, email: r.actor_email }).toEqual({ action, id: null, email: 'SYSTEM' });
      }
      await kit.cleanSlate();
      await world([1, 2]);
      await kit.service.runQuarterStrict(Q3, admin);
      for (const action of ['admin.dividend.settlement.start', 'admin.dividend.settlement.item_credited', 'admin.dividend.settlement.completed', 'admin.dividend.settlement.run']) {
        await kit.auditRows(action);
        for (const r of await auditOf(action)) expect({ action, id: r.actor_id, email: r.actor_email }).toEqual({ action, id: admin.id, email: admin.email });
      }
    });

    it('every refused or no-op manual run leaves an audit row (switch OFF excepted: INV-D1)', async () => {
      await world([1, 2]);
      const runs = async () => (await auditOf('admin.dividend.settlement.run')).map((r: { outcome: string; reason: string | null }) => `${r.outcome}:${r.reason ?? ''}`);
      await expect(kit.service.runQuarterStrict('2026Q4', admin)).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_QUARTER_NOT_LOCKED' } } });
      await kit.setFrom(20264);
      await expect(kit.service.runQuarterStrict(Q3, admin)).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_QUARTER_BEFORE_START' } } });
      await kit.setFrom(null);
      await expect(kit.service.runQuarterStrict(Q3, admin)).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_AUTO_CREDIT_FROM_REQUIRED' } } });
      await kit.setFrom(20261);
      await kit.service.runQuarterStrict(Q3, admin); // COMPLETED: its own row
      await kit.service.runQuarterStrict(Q3, admin); // ALREADY_COMPLETED: a no-op, still a row
      await kit.auditRows('admin.dividend.settlement.run', 5);
      expect((await runs()).sort()).toEqual([
        'denied:DIVIDEND_AUTO_CREDIT_FROM_REQUIRED',
        'denied:DIVIDEND_QUARTER_BEFORE_START',
        'denied:DIVIDEND_QUARTER_NOT_LOCKED',
        'success:',
        'success:',
      ]);
      for (const r of await auditOf('admin.dividend.settlement.run')) expect(r.actor_id).toBe(admin.id);
      // FAILED: refused with a row
      await kit.cleanSlate();
      await world([5, 95]);
      const real = await kit.report.report(Q3);
      jest.spyOn(kit.report, 'report').mockResolvedValue({ ...real, remainder: { ...real.remainder, cents: real.remainder.cents + 1 } } as never);
      await kit.service.runQuarter(Q3);
      jest.restoreAllMocks();
      await kit.ds.query(`DELETE FROM audit_logs WHERE action = 'admin.dividend.settlement.run'`);
      await expect(kit.service.runQuarterStrict(Q3, admin)).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_SETTLEMENT_FAILED' } } });
      expect(await kit.auditRows('admin.dividend.settlement.run')).toBe(1);
      // OFF: nothing persisted
      await kit.setSwitch(false);
      await kit.ds.query(`DELETE FROM audit_logs`);
      await expect(kit.service.runQuarterStrict(Q3, admin)).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_AUTO_CREDIT_DISABLED' } } });
      await new Promise((r) => setTimeout(r, 100));
      expect(await kit.count('audit_logs')).toBe(0);
    });
  });

  describe('DB guards added in round 2 (items 6 and 7)', () => {
    const ins = (status: string, pool: number, rem: number, items: number, paid = 0, q = '2026Q1') =>
      kit.ds.query(
        `INSERT INTO dividend_settlements (quarter, status, pool_cents, remainder_cents, paid_total_twd_cents, total_slots, item_count, tax_bps, rate_intervals, fx_rate, point_usd_value, lock_at, snapshot_at, report_hash)
         VALUES ($1, $2, $3, $4, $5, 0, $6, 0, '[]', 1, 1, now(), now(), $7)`,
        [q, status, pool, rem, paid, items, 'c'.repeat(64)],
      );
    it('a settlement cannot be INSERTed as COMPLETED unless it is an empty balanced quarter, nor with a paid total, nor FAILED with items', async () => {
      await expect(ins('COMPLETED', 1000, 0, 2)).rejects.toThrow(/cannot be inserted as COMPLETED/);
      await expect(ins('COMPLETED', 1000, 100, 0)).rejects.toThrow(/cannot be inserted as COMPLETED/);
      await expect(ins('RUNNING', 1000, 100, 2, 500)).rejects.toThrow(/cannot start with a paid total/);
      await expect(ins('COMPLETED', 1000, 1000, 0, 5)).rejects.toThrow(/cannot start with a paid total/);
      await expect(ins('FAILED', 1000, 100, 3)).rejects.toThrow(/cannot be inserted as FAILED with items/);
      await ins('COMPLETED', 700, 700, 0, 0, '2026Q1'); // an empty quarter whose books balance trivially
      await ins('RUNNING', 1000, 100, 2, 0, '2026Q2');
      await ins('FAILED', 1000, 100, 0, 0, '2026Q3');
      expect(await kit.count('dividend_settlements')).toBe(3);
    });

    it('the wallet table refuses a second DIVIDEND credit for the same item, but not other reasons', async () => {
      await world([5]);
      await kit.service.runQuarter(Q3);
      const [t] = await kit.ds.query(`SELECT wallet_id, user_id, ref_id FROM wallet_transactions WHERE reason = 'DIVIDEND'`);
      const dup = (reason: string) =>
        kit.ds.query(
          `INSERT INTO wallet_transactions (wallet_id, user_id, direction, reason, amount, available_after, frozen_after, ref_type, ref_id) VALUES ($1, $2, 'IN', $3, 1, 1, 0, 'dividend_settlement_item', $4)`,
          [t.wallet_id, t.user_id, reason, t.ref_id],
        );
      await expect(dup('DIVIDEND')).rejects.toThrow(/uq_wallet_transactions_dividend_ref/);
      await expect(dup('ADJUST')).resolves.toBeDefined();
      expect(await kit.ds.query(`SELECT 1 FROM pg_indexes WHERE indexname = 'uq_wallet_transactions_dividend_ref' AND schemaname = current_schema()`)).toHaveLength(1);
    });
  });
});
