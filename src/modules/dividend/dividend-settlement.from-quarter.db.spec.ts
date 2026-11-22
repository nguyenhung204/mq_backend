import 'reflect-metadata';
import { DividendSettlementKit, openDividendSettlementDb, Q3 } from '../../common/testing/dividend-settlement-kit';

/**
 * C5 guard (lead decision): the switch alone arms nothing. `dividendAutoCreditFromQuarter` (YYYYQ code) is the first quarter that may
 * be settled; empty = nothing; earlier quarters are never touched; the guard is read from the DB every time.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('dividendAutoCreditFromQuarter guard on real Postgres', () => {
  jest.setTimeout(180000);
  let kit: DividendSettlementKit;
  beforeAll(async () => {
    kit = await openDividendSettlementDb('t_c5_from');
  });
  afterAll(async () => {
    await kit.close();
  });
  beforeEach(async () => {
    await kit.cleanSlate();
  });

  /** a slot holder from 2026Q1 and sales in Q1, Q2 and Q3 (pools 100, 200, 300 cents x10), switch ON */
  async function world() {
    await kit.addSlots(await kit.mkUser(10), 4, '2026Q1');
    await kit.mkOrder('1000.00', { eligibleAt: '2026-02-10T04:00:00.000Z' });
    await kit.mkOrder('2000.00', { eligibleAt: '2026-05-10T04:00:00.000Z' });
    await kit.mkOrder('3000.00');
    await kit.setSwitch(true);
  }
  const settled = async () => (await kit.ds.query(`SELECT quarter FROM dividend_settlements ORDER BY quarter`)).map((r: { quarter: string }) => r.quarter);
  const itemQuarters = async () => (await kit.ds.query(`SELECT DISTINCT quarter FROM dividend_settlement_items ORDER BY 1`)).map((r: { quarter: string }) => r.quarter);
  const admin = { id: '00000000-0000-4000-8000-000000000900', email: 'root@example.com' };

  it('switch ON and the first quarter NOT SET: nothing at all is written (no C5 row, wallet tx, audit row, fx read, notification) and the run route says 409 DIVIDEND_AUTO_CREDIT_FROM_REQUIRED', async () => {
    await world();
    await kit.setFrom(null);
    const before = { tx: await kit.count('wallet_transactions'), audit: await kit.count('audit_logs') };
    expect(await kit.service.candidateQuarters()).toEqual([]);
    expect(await kit.service.runAll()).toEqual([]);
    for (const q of ['2026Q1', Q3, '2026Q4']) expect(await kit.service.runQuarter(q)).toMatchObject({ outcome: 'FROM_REQUIRED', settlementId: null, credited: 0 });
    await expect(kit.service.runQuarterStrict(Q3, admin)).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_AUTO_CREDIT_FROM_REQUIRED' } } });
    await new Promise((r) => setTimeout(r, 100));
    expect(await kit.count('dividend_settlements')).toBe(0);
    expect(await kit.count('dividend_settlement_items')).toBe(0);
    expect(await kit.count('wallet_transactions')).toBe(before.tx);
    // the only persisted row is the refused manual run itself (switch ON: a refusal is audited, nothing else is)
    expect(await kit.count('audit_logs')).toBe(before.audit + 1);
    expect((await kit.ds.query(`SELECT action, outcome, reason FROM audit_logs ORDER BY ts DESC LIMIT 1`))[0]).toEqual({ action: 'admin.dividend.settlement.run', outcome: 'denied', reason: 'DIVIDEND_AUTO_CREDIT_FROM_REQUIRED' });
    expect(kit.ctx.fx.calls).toBe(0);
    expect(kit.ctx.notify.toUser).not.toHaveBeenCalled();
    expect(kit.ctx.notify.toPayoutStaff).not.toHaveBeenCalled();
    expect(await kit.service.autoCreditState()).toEqual({ enabled: true, fromQuarter: null, fromQuarterCode: null, armed: false });
  });

  it('a stored value that is not a valid YYYYQ code (raw SQL, bypassing the settings API) counts as not set', async () => {
    await world();
    for (const raw of ['20265', '5', '"20264"', 'true', '20264.5', '19994']) {
      await kit.ds.query(`DELETE FROM system_settings WHERE key = 'dividendAutoCreditFromQuarter'`);
      await kit.ds.query(`INSERT INTO system_settings (key, value) VALUES ('dividendAutoCreditFromQuarter', $1::jsonb)`, [raw]);
      expect(await kit.service.candidateQuarters()).toEqual([]);
      expect(await kit.service.runAll()).toEqual([]);
      expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'FROM_REQUIRED' });
    }
    expect(await kit.count('dividend_settlements')).toBe(0);
  });

  it('switch OFF with the first quarter set is still INV-D1: nothing is written', async () => {
    await world();
    await kit.setSwitch(false);
    await kit.setFrom(20261);
    expect(await kit.service.runAll()).toEqual([]);
    expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'DISABLED' });
    await expect(kit.service.runQuarterStrict(Q3, admin)).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_AUTO_CREDIT_DISABLED' } } });
    expect(await kit.count('dividend_settlements')).toBe(0);
  });

  it.each([
    [20261, ['2026Q1', '2026Q2', '2026Q3']],
    [20262, ['2026Q2', '2026Q3']],
    [20263, ['2026Q3']],
    [20264, []],
    [20271, []],
  ])('boundary: first quarter %i settles exactly %j (before: never, at: yes, after: yes) and the quarters before it get no items', async (from, expected) => {
    await world();
    await kit.setFrom(from);
    const key0 = `${Math.floor(from / 10)}Q${from % 10}`;
    expect(await kit.service.candidateQuarters()).toEqual(['2026Q1', '2026Q2', '2026Q3', '2026Q4'].filter((q) => q >= key0));
    const out = await kit.service.runAll();
    expect(out.map((r) => r.quarter)).toEqual(expected);
    expect(await settled()).toEqual(expected);
    expect(await itemQuarters()).toEqual(expected);
    const key = `${Math.floor(from / 10)}Q${from % 10}`;
    for (const q of ['2026Q1', '2026Q2', '2026Q3']) {
      if (q < key) {
        expect(await kit.service.runQuarter(q)).toMatchObject({ outcome: 'BEFORE_START', settlementId: null });
        await expect(kit.service.runQuarterStrict(q, admin)).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_QUARTER_BEFORE_START' } } });
      }
    }
    expect(await settled()).toEqual(expected);
  });

  it('the run route refusal carries the quarter and the first quarter; the quarter AT the boundary and later are accepted once locked', async () => {
    await world();
    await kit.setFrom(20263);
    const err = await kit.service.runQuarterStrict('2026Q2', admin).catch((e) => e);
    expect(err.response.error).toMatchObject({ code: 'DIVIDEND_QUARTER_BEFORE_START', details: { quarter: '2026Q2', fromQuarter: '2026Q3' } });
    expect(err.getStatus()).toBe(409);
    expect(await kit.service.runQuarterStrict('2026Q3', admin)).toMatchObject({ outcome: 'COMPLETED' });
    // not locked still wins over nothing: the current quarter is at/after the boundary but not locked
    await expect(kit.service.runQuarterStrict('2026Q4', admin)).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_QUARTER_NOT_LOCKED' } } });
  });

  it('the setting changed between two cron ticks is honoured at each tick; finished settlements are never deleted or touched', async () => {
    await world();
    await kit.setFrom(20263);
    expect((await kit.service.runAll()).map((r) => r.quarter)).toEqual(['2026Q3']);
    const q3 = await kit.ds.query(`SELECT id, report_hash, status FROM dividend_settlements WHERE quarter = '2026Q3'`);
    await kit.setFrom(20262); // lowered: Q2 becomes eligible
    expect((await kit.service.runAll()).map((r) => r.quarter)).toEqual(['2026Q2']);
    await kit.setFrom(20264); // raised past everything: nothing further, nothing removed
    expect(await kit.service.runAll()).toEqual([]);
    expect(await settled()).toEqual(['2026Q2', '2026Q3']);
    expect(await kit.ds.query(`SELECT id, report_hash, status FROM dividend_settlements WHERE quarter = '2026Q3'`)).toEqual(q3);
    // even a COMPLETED quarter is refused by the route once it is before the first quarter (the refusal comes first)
    expect(await kit.service.runQuarter('2026Q3')).toMatchObject({ outcome: 'BEFORE_START' });
    await kit.setFrom(null);
    expect(await kit.service.runAll()).toEqual([]);
    expect(await kit.count('dividend_settlements')).toBe(2);
    expect(await kit.count('wallet_transactions')).toBe(2);
  });

  it('raising the first quarter in the middle of a run stops paying at once (RUNNING, not FAILED); lowering it again resumes without double payment', async () => {
    await kit.mkOrder('1000000.00');
    for (let i = 0; i < 4; i += 1) await kit.addSlots(await kit.mkUser(10 + i), i + 1);
    await kit.setSwitch(true);
    let n = 0;
    kit.service.beforeItem = async () => {
      n += 1;
      if (n === 3) await kit.setFrom(20264);
    };
    expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'PARTIAL', credited: 2, pending: 2 });
    expect((await kit.ds.query(`SELECT status FROM dividend_settlements`))[0].status).toBe('RUNNING');
    expect(await kit.count('wallet_transactions')).toBe(2);
    kit.service.beforeItem = null;
    await kit.setFrom(20263);
    expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'COMPLETED', credited: 2 });
    expect(await kit.count('wallet_transactions')).toBe(4);
  });

  it('the first quarter raised right after the last account was paid: the books are not closed (RUNNING) until it is lowered again', async () => {
    await kit.mkOrder('1000000.00');
    for (let i = 0; i < 2; i += 1) await kit.addSlots(await kit.mkUser(10 + i), i + 1);
    await kit.setSwitch(true);
    kit.service.afterCredit = async (id, em) => {
      const [left] = await em.query(`SELECT COUNT(*)::int AS n FROM dividend_settlement_items WHERE status = 'PENDING' AND id <> $1`, [id]);
      if (left.n === 0) await kit.setFrom(20264);
    };
    const r = await kit.service.runQuarter(Q3);
    kit.service.afterCredit = null;
    expect(r).toMatchObject({ outcome: 'PARTIAL', credited: 2, pending: 0 });
    expect((await kit.ds.query(`SELECT status FROM dividend_settlements`))[0].status).toBe('RUNNING');
    await kit.setFrom(20263);
    expect(await kit.service.runQuarter(Q3)).toMatchObject({ outcome: 'COMPLETED', credited: 0 });
  });

  it('a quarter earlier than the setting never gets items, even with concurrent runs from several instances and a first quarter raised while the snapshot is being computed', async () => {
    await world();
    await kit.setFrom(20263);
    const others = [await kit.sibling(), await kit.sibling()];
    try {
      const all = [kit, ...others, kit, ...others];
      await Promise.all([...all.map((s) => s.service.runQuarter('2026Q2')), ...all.map((s) => s.service.runAll())]);
      expect(await itemQuarters()).toEqual(['2026Q3']);
      expect(await settled()).toEqual(['2026Q3']);
      // the first quarter is raised while Q3's report is still being computed: the snapshot transaction sees it
      await kit.cleanSlate();
      await world();
      await kit.setFrom(20263);
      const real = await kit.report.report(Q3);
      const spy = jest.spyOn(others[0].report, 'report').mockImplementation(async () => {
        await kit.setFrom(20264);
        return real;
      });
      expect(await others[0].service.runQuarter(Q3)).toMatchObject({ outcome: 'BEFORE_START' });
      spy.mockRestore();
      expect(await kit.count('dividend_settlements')).toBe(0);
      expect(await kit.count('dividend_settlement_items')).toBe(0);
      expect(await kit.count('wallet_transactions')).toBe(0);
    } finally {
      for (const o of others) await o.close();
    }
  });

  it('the guard is read from the database, not a cache: a change made through another connection is seen by the very next check', async () => {
    await world();
    expect(await kit.service.gate(kit.ds, Q3)).toBe('OK');
    await kit.ds.query(`UPDATE system_settings SET value = '20264'::jsonb WHERE key = 'dividendAutoCreditFromQuarter'`);
    expect(await kit.service.gate(kit.ds, Q3)).toBe('BEFORE_START');
    expect(await kit.service.gate(kit.ds, '2026Q4')).toBe('OK');
    await kit.ds.query(`DELETE FROM system_settings WHERE key = 'dividendAutoCreditFromQuarter'`);
    expect(await kit.service.gate(kit.ds, '2026Q4')).toBe('FROM_REQUIRED');
    await kit.setSwitch(false);
    expect(await kit.service.gate(kit.ds, '2026Q4')).toBe('DISABLED');
  });
});
