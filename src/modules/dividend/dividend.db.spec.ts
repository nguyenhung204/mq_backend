import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { SystemSettings1724700000000 } from '../../database/migrations/1724700000000-SystemSettings';
import { AppendOnlyTruncateGuard1724760000000 } from '../../database/migrations/1724760000000-AppendOnlyTruncateGuard';
import { DividendRates1724740000000 } from '../../database/migrations/1724740000000-DividendRates';
import { DividendSlots1724750000000 } from '../../database/migrations/1724750000000-DividendSlots';
import { Order } from '../orders/entities/order.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { User } from '../users/entities/user.entity';
import { SettingsService } from '../settings/settings.service';
import { addDays } from './dividend-calc';
import { DividendLockService } from './dividend-lock.service';
import { DividendRatesService, taipeiToday } from './dividend-rates.service';
import { excludeTaxCents } from './dividend-calc';
import { DividendReportService, REMAINDER_LABEL } from './dividend-report.service';
import { DividendSlotsService } from './dividend-slots.service';

/** R2b-e on real Postgres: append-only, lock, transfer atomicity, caps under concurrency, the report query. */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('dividend module on real Postgres (R2b-e)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const ADMIN = { id: U(900) } as unknown as AuthUser;
  const audit = { info: jest.fn(), error: jest.fn() };

  let caps: Record<string, number | null> = {};
  let taxBps = 0;
  let taxBpsAtLock = 0; // what the settings history says for the lock instant (stub of getAsOf)
  const settings = {
    get: async (k: string) => caps[k] ?? null,
    getDividendTaxRateBps: async (asOf?: Date) => (asOf ? taxBpsAtLock : taxBps),
  } as unknown as SettingsService;
  let locks: DividendLockService;

  let rates: DividendRatesService;
  let slots: DividendSlotsService;
  let report: DividendReportService;
  // fixed clock inside 2026Q4 (Taipei 2026-11-15 11:00)
  const NOW = new Date('2026-11-15T03:00:00.000Z');

  beforeAll(async () => {
    ds = await openScratchDb('t_dividend', { entities: [Order, RmaRequest, User], synchronize: true });
    const qr = ds.createQueryRunner();
    for (const m of [new SystemSettings1724700000000(), new DividendRates1724740000000(), new DividendSlots1724750000000()]) {
      await m.up(qr);
      await m.up(qr); // idempotent
    }
    const guard = new AppendOnlyTruncateGuard1724760000000();
    await guard.up(qr);
    await guard.up(qr); // idempotent
    await qr.release();
    rates = new DividendRatesService(ds, audit as never);
    locks = new DividendLockService(ds);
    slots = new DividendSlotsService(ds, settings, locks, audit as never);
    report = new DividendReportService(ds, locks, slots, rates, settings);
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_dividend');
  });

  /** XX in force since "always" (history row dated 2000-01-01), straight into the settings tables. */
  async function setXX(days: number | null) {
    await ds.query(`DELETE FROM system_settings WHERE key = 'dividendEditWindowDays'`);
    if (days !== null) {
      await ds.query(`INSERT INTO system_settings (key, value) VALUES ('dividendEditWindowDays', $1::jsonb)`, [JSON.stringify(days)]);
      await ds.query(
        `INSERT INTO system_settings_history (key, old_value, new_value, reason, at) VALUES ('dividendEditWindowDays', 'null'::jsonb, $1::jsonb, 'test', '2000-01-01T00:00:00Z')`,
        [JSON.stringify(days)],
      );
    }
  }

  async function user(n: number) {
    await ds.query(
      `INSERT INTO users (id, email, password_hash, roles, status) VALUES ($1, $2, 'x', 'BUYER', 'ACTIVE') ON CONFLICT DO NOTHING`,
      [U(n), `u${n}@example.com`],
    );
    return U(n);
  }

  beforeEach(async () => {
    audit.info.mockReset();
    await setXX(null);
    caps = {};
    slots.now = () => NOW;
    rates.now = () => new Date();
    report.now = () => NOW;
    // append-only tables are cleared by dropping the triggers for the test only
    await ds.query(`ALTER TABLE system_settings_history DISABLE TRIGGER trg_system_settings_history_append_only`);
    await ds.query(`DELETE FROM system_settings_history`);
    await ds.query(`ALTER TABLE system_settings_history ENABLE TRIGGER trg_system_settings_history_append_only`);
    for (const t of ['dividend_slot_entries', 'dividend_rates']) {
      const trg = t === 'dividend_rates' ? 'trg_dividend_rates_guard' : 'trg_dividend_slot_entries_append_only';
      await ds.query(`ALTER TABLE ${t} DISABLE TRIGGER ${trg}`);
      await ds.query(`DELETE FROM ${t}`);
      await ds.query(`ALTER TABLE ${t} ENABLE TRIGGER ${trg}`);
    }
    await ds.query('DELETE FROM rma_requests');
    await ds.query('DELETE FROM orders');
    await ds.query('DELETE FROM users');
  });

  describe('append-only tables', () => {
    it('slot entries reject UPDATE and DELETE, negative slots, bad quarter, half-linked transfer rows', async () => {
      await user(1);
      await slots.setSlots(ADMIN, { userId: U(1), slots: 3, reason: 'first' });
      await expect(ds.query(`UPDATE dividend_slot_entries SET slots = 9`)).rejects.toThrow(/append-only/);
      await expect(ds.query(`DELETE FROM dividend_slot_entries`)).rejects.toThrow(/append-only/);
      const ins = (cols: string, vals: string) =>
        ds.query(`INSERT INTO dividend_slot_entries (user_id, quarter, slots, kind, reason, created_by${cols}) VALUES ('${U(1)}', '2026Q4', 1, 'SET', 'r', '${U(9)}'${vals})`);
      await expect(ds.query(`INSERT INTO dividend_slot_entries (user_id, quarter, slots, kind, reason, created_by) VALUES ('${U(1)}', '2026Q4', -1, 'SET', 'r', '${U(9)}')`)).rejects.toThrow(/ck_dividend_slot_entries_slots/);
      await expect(ds.query(`INSERT INTO dividend_slot_entries (user_id, quarter, slots, kind, reason, created_by) VALUES ('${U(1)}', '2026Q5', 1, 'SET', 'r', '${U(9)}')`)).rejects.toThrow(/ck_dividend_slot_entries_quarter/);
      await expect(ins(', transfer_id', `, '${U(5)}'`)).rejects.toThrow(/ck_dividend_slot_entries_transfer/);
      await expect(
        ds.query(`INSERT INTO dividend_slot_entries (user_id, quarter, slots, kind, reason, created_by) VALUES ('${U(1)}', '2026Q4', 1, 'TRANSFER_IN', 'r', '${U(9)}')`),
      ).rejects.toThrow(/ck_dividend_slot_entries_transfer/);
    });

    it('TRUNCATE is refused on all three append-only tables (statement-level trigger), data survives', async () => {
      await user(1);
      await slots.setSlots(ADMIN, { userId: U(1), slots: 3, reason: 'first' });
      await rates.create(ADMIN, { ratePercent: 12, effectiveDate: addDays(taipeiToday(new Date()), 30), reason: 'client' });
      await ds.query(
        `INSERT INTO system_settings_history (key, old_value, new_value, reason) VALUES ('maxTotalSlots', 'null'::jsonb, '5'::jsonb, 'x')`,
      );
      for (const t of ['dividend_slot_entries', 'dividend_rates', 'system_settings_history']) {
        await expect(ds.query(`TRUNCATE ${t}`)).rejects.toThrow(/TRUNCATE is not allowed/);
        await expect(ds.query(`TRUNCATE ${t} CASCADE`)).rejects.toThrow(/TRUNCATE is not allowed/);
        expect(await ds.query(`SELECT count(*)::int AS n FROM ${t}`)).not.toEqual([{ n: 0 }]);
      }
    });

    it('rate rows reject UPDATE, DELETE and an effective date in the past even through raw SQL', async () => {
      const future = addDays(taipeiToday(new Date()), 30);
      await rates.create(ADMIN, { ratePercent: 12, effectiveDate: future, reason: 'client' });
      await expect(ds.query(`UPDATE dividend_rates SET rate_bps = 1`)).rejects.toThrow(/append-only/);
      await expect(ds.query(`DELETE FROM dividend_rates`)).rejects.toThrow(/append-only/);
      const past = addDays(taipeiToday(new Date()), -1);
      await expect(
        ds.query(`INSERT INTO dividend_rates (rate_bps, effective_date, reason) VALUES (1000, '${past}', 'x')`),
      ).rejects.toThrow(/in the past/);
      await expect(
        ds.query(`INSERT INTO dividend_rates (rate_bps, effective_date, reason) VALUES (10001, '${future}', 'x')`),
      ).rejects.toThrow(/ck_dividend_rates_bps/);
    });
  });

  describe('rates (R2b)', () => {
    it('default 10% with no rows; a new rate needs a date that is today or later (Taipei); history shows who/why', async () => {
      const empty = await rates.list();
      expect(empty.items).toEqual([]);
      expect(empty.current).toMatchObject({ rateBps: 1000, rateId: null });

      const today = taipeiToday(new Date());
      await expect(rates.create(ADMIN, { ratePercent: 12, effectiveDate: addDays(today, -1), reason: 'late' })).rejects.toMatchObject({
        response: { error: { code: 'DIVIDEND_INPUT_INVALID' } },
      });
      await expect(rates.create(ADMIN, { ratePercent: 12, effectiveDate: '2026-02-30', reason: 'x' })).rejects.toMatchObject({
        response: { error: { code: 'DIVIDEND_INPUT_INVALID' } },
      });
      await expect(rates.create(ADMIN, { ratePercent: 12.345, effectiveDate: today, reason: 'x' })).rejects.toBeDefined();
      for (const bad of [12.345, 1e-9, 0.001, 0.005, 10.004]) {
        await expect(rates.create(ADMIN, { ratePercent: bad, effectiveDate: today, reason: 'x' })).rejects.toMatchObject({
          response: { error: { code: 'DIVIDEND_INPUT_INVALID' } },
        });
      }
      await expect(rates.create(ADMIN, { ratePercent: 101, effectiveDate: today, reason: 'x' })).rejects.toBeDefined();
      expect((await rates.list()).items).toEqual([]);

      const next = addDays(today, 10);
      await rates.create(ADMIN, { ratePercent: 0.07, effectiveDate: addDays(today, 3), reason: 'tiny but exact' });
      expect((await rates.list()).items[0].rateBps).toBe(7);
      const created = await rates.create(ADMIN, { ratePercent: 12.5, effectiveDate: next, reason: 'client letter' });
      expect(created).toMatchObject({ rateBps: 1250, ratePercent: 12.5, effectiveDate: next, status: 'upcoming', createdBy: ADMIN.id });
      const list = await rates.list();
      expect(list.current.rateBps).toBe(1000); // not in force yet
      expect(list.items[0]).toMatchObject({ reason: 'client letter', current: false, status: 'upcoming' });
      expect(audit.info).toHaveBeenCalledWith(expect.objectContaining({ action: 'admin.dividend.rate.create' }));
    });

    it('today is allowed, but a date that already applies cannot be replaced; a future date can be superseded', async () => {
      const nowInstant = new Date();
      rates.now = () => nowInstant;
      const today = taipeiToday(nowInstant);
      await rates.create(ADMIN, { ratePercent: 8, effectiveDate: today, reason: 'now' });
      await expect(rates.create(ADMIN, { ratePercent: 9, effectiveDate: today, reason: 'rewrite' })).rejects.toMatchObject({
        response: { error: { code: 'DIVIDEND_RATE_CONFLICT' } },
      });
      expect((await rates.list()).current.rateBps).toBe(800);

      const f = addDays(today, 5);
      await rates.create(ADMIN, { ratePercent: 11, effectiveDate: f, reason: 'typo' });
      await rates.create(ADMIN, { ratePercent: 13, effectiveDate: f, reason: 'fix' });
      const items = (await rates.list()).items;
      expect(items.filter((i) => i.effectiveDate === f).map((i) => [i.ratePercent, i.status])).toEqual([
        [13, 'upcoming'],
        [11, 'superseded'],
      ]);
      expect(await ds.query(`SELECT count(*)::int AS n FROM dividend_rates`)).toEqual([{ n: 3 }]); // nothing was rewritten
    });

    it('newest-first ordering uses the numeric seq (9 -> 10 must not sort as text)', async () => {
      await user(1);
      const f = addDays(taipeiToday(new Date()), 9);
      for (let i = 1; i <= 12; i += 1) {
        await rates.create(ADMIN, { ratePercent: i, effectiveDate: f, reason: `r${i}` });
        await slots.setSlots(ADMIN, { userId: U(1), slots: i, reason: `s${i}` });
      }
      const items = (await rates.list()).items;
      expect(items.map((i) => i.ratePercent)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
      expect(items[0].status).toBe('upcoming');
      expect((await slots.history({ userId: U(1) })).map((h) => h.slots)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
      expect((await slots.history({})).map((h) => h.slots)[0]).toBe(12);
    });

    it('concurrent writers of the same future date both land (serialised, latest seq wins)', async () => {
      const f = addDays(taipeiToday(new Date()), 7);
      await Promise.all([
        rates.create(ADMIN, { ratePercent: 5, effectiveDate: f, reason: 'a' }),
        rates.create(ADMIN, { ratePercent: 6, effectiveDate: f, reason: 'b' }),
      ]);
      const items = (await rates.list()).items;
      expect(items).toHaveLength(2);
      expect(items.map((i) => i.status).sort()).toEqual(['superseded', 'upcoming']);
    });
  });

  describe('slots (R2c, R8)', () => {
    it('append-only versions: who/when/why recorded, the latest number of the quarter wins, no-op rejected', async () => {
      await user(1);
      await slots.setSlots(ADMIN, { userId: U(1), slots: 1, reason: 'start of quarter' });
      await slots.setSlots(ADMIN, { userId: U(1), slots: 3, reason: 'bought two' });
      await expect(slots.setSlots(ADMIN, { userId: U(1), slots: 3, reason: 'again' })).rejects.toMatchObject({
        response: { error: { code: 'DIVIDEND_INPUT_INVALID' } },
      });
      const h = await slots.holdings('2026Q4');
      expect(h.items).toEqual([expect.objectContaining({ userId: U(1), slots: 3, sinceQuarter: '2026Q4' })]);
      const hist = await slots.history({ userId: U(1) });
      expect(hist.map((x) => [x.slots, x.reason, x.createdBy, x.kind])).toEqual([
        [3, 'bought two', ADMIN.id, 'SET'],
        [1, 'start of quarter', ADMIN.id, 'SET'],
      ]);
      expect(await ds.query(`SELECT count(*)::int AS n FROM dividend_slot_entries`)).toEqual([{ n: 2 }]);
      expect(audit.info).toHaveBeenCalledWith(expect.objectContaining({ action: 'admin.dividend.slots.set', reason: 'bought two' }));
    });

    it('unknown user, future quarter and a past expiry are rejected; nothing is written', async () => {
      await user(1);
      await expect(slots.setSlots(ADMIN, { userId: U(77), slots: 1, reason: 'x' })).rejects.toMatchObject({
        response: { error: { code: 'DIVIDEND_USER_NOT_FOUND' } },
      });
      await expect(slots.setSlots(ADMIN, { userId: U(1), slots: 1, quarter: '2027Q1', reason: 'x' })).rejects.toBeDefined();
      await expect(slots.setSlots(ADMIN, { userId: U(1), slots: 1, quarter: 'bogus', reason: 'x' })).rejects.toBeDefined();
      await expect(
        slots.setSlots(ADMIN, { userId: U(1), slots: 1, expiresAt: new Date('2026-09-01T00:00:00Z'), reason: 'x' }),
      ).rejects.toBeDefined();
      await expect(slots.setSlots(ADMIN, { userId: U(1), slots: -1, reason: 'x' })).rejects.toBeDefined();
      await expect(slots.setSlots(ADMIN, { userId: U(1), slots: 1.5, reason: 'x' })).rejects.toBeDefined();
      expect(await ds.query(`SELECT count(*)::int AS n FROM dividend_slot_entries`)).toEqual([{ n: 0 }]);
    });

    it('R8: a locked quarter rejects every edit with DIVIDEND_QUARTER_LOCKED and writes nothing', async () => {
      await user(1);
      await user(2);
      // Q3 ended 2026-10-01 00:00 Taipei; XX = 0 -> locked from 2026-09-30T16:01:00Z
      await expect(slots.setSlots(ADMIN, { userId: U(1), slots: 5, quarter: '2026Q3', reason: 'late fix' })).rejects.toMatchObject({
        response: { error: { code: 'DIVIDEND_QUARTER_LOCKED', details: { quarter: '2026Q3' } } },
      });
      await expect(
        slots.transfer(ADMIN, { fromUserId: U(1), toUserId: U(2), slots: 1, quarter: '2026Q3', reason: 'late' }),
      ).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_QUARTER_LOCKED' } } });
      expect(await ds.query(`SELECT count(*)::int AS n FROM dividend_slot_entries`)).toEqual([{ n: 0 }]);

      // the current quarter is open
      await slots.setSlots(ADMIN, { userId: U(1), slots: 5, reason: 'ok' });
    });

    it('R8 window: with XX = 15 the just-closed quarter stays editable until 00:01 of day T+XX+1, then locks', async () => {
      await user(1);
      await setXX(15);
      slots.now = () => new Date('2026-10-15T16:00:59.999Z'); // 1 ms before 2026-10-16 00:01 Taipei
      await slots.setSlots(ADMIN, { userId: U(1), slots: 4, quarter: '2026Q3', reason: 'inside window' });
      slots.now = () => new Date('2026-10-15T16:01:00.000Z');
      await expect(slots.setSlots(ADMIN, { userId: U(1), slots: 6, quarter: '2026Q3', reason: 'too late' })).rejects.toMatchObject({
        response: { error: { code: 'DIVIDEND_QUARTER_LOCKED' } },
      });
      // the edit made inside the window counts for Q3 AND carries into Q4
      expect((await slots.holdings('2026Q3')).items[0].slots).toBe(4);
      expect((await slots.holdings('2026Q4')).items[0].slots).toBe(4);
    });

    it('expiry: slots stop counting at the end of the quarter they expire in; earlier quarters keep them', async () => {
      await user(1);
      // expires inside 2027Q1: 2026Q4 still holds the 5 slots at its end, 2027Q1 holds 0
      await slots.setSlots(ADMIN, { userId: U(1), slots: 5, expiresAt: new Date('2027-02-15T00:00:00Z'), reason: 'trial' });
      expect((await slots.holdings('2026Q4')).items).toEqual([expect.objectContaining({ slots: 5, expiresAt: '2027-02-15T00:00:00.000Z' })]);
      expect((await slots.holdings('2027Q1')).items).toEqual([expect.objectContaining({ slots: 0, expiresAt: '2027-02-15T00:00:00.000Z' })]);
      const entries = await ds.query(`SELECT slots, expires_at FROM dividend_slot_entries`);
      expect(entries).toHaveLength(1); // expiry is data, no row was rewritten
    });

    it('an expiry on or before the end of the quarter it applies from is refused: such slots count 0 at quarter end (and would slip past the cap)', async () => {
      await user(1);
      for (const at of ['2026-12-15T00:00:00Z', '2026-12-31T16:00:00Z' /* exactly the end of 2026Q4 (Taipei) */]) {
        await expect(slots.setSlots(ADMIN, { userId: U(1), slots: 1000, expiresAt: new Date(at), reason: 'x' })).rejects.toMatchObject({
          response: { error: { code: 'DIVIDEND_INPUT_INVALID' } },
        });
      }
      // one millisecond after the end is accepted (and then the cap of 100 binds)
      caps = { maxSlotsPerAccount: 100, maxTotalSlots: null };
      await expect(slots.setSlots(ADMIN, { userId: U(1), slots: 1000, expiresAt: new Date('2026-12-31T16:00:00.001Z'), reason: 'x' })).rejects.toMatchObject({
        response: { error: { code: 'DIVIDEND_SLOT_CAP_EXCEEDED' } },
      });
      await slots.setSlots(ADMIN, { userId: U(1), slots: 100, expiresAt: new Date('2026-12-31T16:00:00.001Z'), reason: 'x' });
      expect(await ds.query(`SELECT count(*)::int AS n FROM dividend_slot_entries`)).toEqual([{ n: 1 }]);
    });

    it('caps from settings: per-account and total bind new writes (set and transfer receiver)', async () => {
      for (const n of [1, 2, 3]) await user(n);
      caps = { maxSlotsPerAccount: 5, maxTotalSlots: 8 };
      await expect(slots.setSlots(ADMIN, { userId: U(1), slots: 6, reason: 'x' })).rejects.toMatchObject({
        response: { error: { code: 'DIVIDEND_SLOT_CAP_EXCEEDED' } },
      });
      await slots.setSlots(ADMIN, { userId: U(1), slots: 5, reason: 'x' });
      await slots.setSlots(ADMIN, { userId: U(2), slots: 3, reason: 'x' });
      await expect(slots.setSlots(ADMIN, { userId: U(3), slots: 1, reason: 'x' })).rejects.toMatchObject({
        response: { error: { code: 'DIVIDEND_SLOT_CAP_EXCEEDED' } },
      });
      await expect(
        slots.transfer(ADMIN, { fromUserId: U(2), toUserId: U(1), slots: 1, reason: 'x' }),
      ).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_SLOT_CAP_EXCEEDED' } } }); // U1 would hold 6
      await slots.transfer(ADMIN, { fromUserId: U(1), toUserId: U(2), slots: 2, reason: 'ok' }); // total unchanged
      // lowering is always allowed, also when a later cap change put the state over it
      caps = { maxSlotsPerAccount: 2, maxTotalSlots: 3 };
      await slots.setSlots(ADMIN, { userId: U(2), slots: 4, reason: 'down from 5' });
      expect(await ds.query(`SELECT count(*)::int AS n FROM dividend_slot_entries`)).toEqual([{ n: 5 }]);
    });

    it('transfer = two linked legs in ONE transaction; who/when/why on both', async () => {
      await user(1);
      await user(2);
      await slots.setSlots(ADMIN, { userId: U(1), slots: 5, reason: 'seed' });
      await slots.setSlots(ADMIN, { userId: U(2), slots: 1, reason: 'seed' });
      const r = await slots.transfer(ADMIN, { fromUserId: U(1), toUserId: U(2), slots: 2, reason: 'sold to B' });
      expect(r.legs.map((l) => [l.userId, l.kind, l.slots, l.counterpartyUserId])).toEqual([
        [U(1), 'TRANSFER_OUT', 3, U(2)],
        [U(2), 'TRANSFER_IN', 3, U(1)],
      ]);
      expect(new Set(r.legs.map((l) => l.transferId)).size).toBe(1);
      expect(r.legs.every((l) => l.reason === 'sold to B' && l.createdBy === ADMIN.id && l.createdAt)).toBe(true);
      const h = await slots.holdings();
      expect(h.items.map((i) => [i.userId, i.slots])).toEqual([[U(1), 3], [U(2), 3]]); // equal counts: by user id
      expect(h.totalSlots).toBe(6); // conserved
    });

    it('transfer of the ENTIRE balance leaves the source at 0 and the receiver with all of it; one more slot is refused', async () => {
      await user(1);
      await user(2);
      await slots.setSlots(ADMIN, { userId: U(1), slots: 5, reason: 'seed' });
      await expect(
        slots.transfer(ADMIN, { fromUserId: U(1), toUserId: U(2), slots: 6, reason: 'too many' }),
      ).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_SLOT_INSUFFICIENT' } } });
      const r = await slots.transfer(ADMIN, { fromUserId: U(1), toUserId: U(2), slots: 5, reason: 'all of it' });
      expect(r.legs.map((l) => [l.userId, l.slots])).toEqual([[U(1), 0], [U(2), 5]]);
      const h = await slots.holdings();
      expect(h.items.map((i) => [i.userId, i.slots])).toEqual([[U(2), 5]]);
      expect(h.totalSlots).toBe(5);
    });

    it('transfer atomicity: a failure on the second leg leaves NEITHER leg behind', async () => {
      await user(1);
      await user(2);
      await slots.setSlots(ADMIN, { userId: U(1), slots: 5, reason: 'seed' });
      await ds.query(`
        CREATE OR REPLACE FUNCTION t_div_boom() RETURNS trigger AS $$
        BEGIN IF NEW.kind = 'TRANSFER_IN' THEN RAISE EXCEPTION 'boom'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
      await ds.query(`CREATE TRIGGER t_div_boom_trg BEFORE INSERT ON dividend_slot_entries FOR EACH ROW EXECUTE FUNCTION t_div_boom()`);
      try {
        await expect(slots.transfer(ADMIN, { fromUserId: U(1), toUserId: U(2), slots: 2, reason: 'x' })).rejects.toThrow(/boom/);
      } finally {
        await ds.query(`DROP TRIGGER t_div_boom_trg ON dividend_slot_entries`);
      }
      expect(await ds.query(`SELECT user_id, kind, slots FROM dividend_slot_entries ORDER BY seq`)).toEqual([
        { user_id: U(1), kind: 'SET', slots: 5 },
      ]);
      expect(audit.info).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'admin.dividend.slots.transfer' }));
    });

    it('transfer at an older open quarter is refused when an account has a later version (no slots created or destroyed)', async () => {
      await user(1);
      await user(2);
      await setXX(15);
      slots.now = () => new Date('2026-10-10T00:00:00Z'); // Q3 still open (XX = 15), Q4 current
      await slots.setSlots(ADMIN, { userId: U(1), slots: 5, quarter: '2026Q3', reason: 'seed' });
      await slots.setSlots(ADMIN, { userId: U(1), slots: 2, quarter: '2026Q4', reason: 'later version' });
      const total = async () => (await slots.holdings('2026Q4')).totalSlots;
      expect(await total()).toBe(2);
      await expect(
        slots.transfer(ADMIN, { fromUserId: U(1), toUserId: U(2), slots: 3, quarter: '2026Q3', reason: 'x' }),
      ).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_INPUT_INVALID', details: { laterQuarters: ['2026Q4'] } } } });
      // mirror: the receiver has the later version
      await slots.setSlots(ADMIN, { userId: U(2), slots: 1, quarter: '2026Q4', reason: 'later version' });
      await expect(
        slots.transfer(ADMIN, { fromUserId: U(1), toUserId: U(2), slots: 3, quarter: '2026Q3', reason: 'x' }),
      ).rejects.toBeDefined();
      expect(await total()).toBe(3);
      expect(await ds.query(`SELECT count(*)::int AS n FROM dividend_slot_entries WHERE kind <> 'SET'`)).toEqual([{ n: 0 }]);
      // at the latest quarter it works and conserves the total
      await slots.transfer(ADMIN, { fromUserId: U(1), toUserId: U(2), slots: 1, quarter: '2026Q4', reason: 'ok' });
      expect(await total()).toBe(3);
    });

    it('R8 reads the FULL XX history from the database: with > 200 changes a locked quarter stays locked', async () => {
      await user(1);
      // XX = 0 until 2026-10-05 (Q3 locked at 2026-10-01 00:01 Taipei under it), then 250 later changes
      await ds.query(`DELETE FROM system_settings WHERE key = 'dividendEditWindowDays'`);
      await ds.query(
        `INSERT INTO system_settings_history (key, old_value, new_value, reason, at)
         SELECT 'dividendEditWindowDays', CASE WHEN g = 1 THEN 'null'::jsonb ELSE to_jsonb(300 + (g % 2)) END, to_jsonb(300 + ((g + 1) % 2)),
                'bulk', timestamptz '2026-10-05T00:00:00Z' + (g || ' minutes')::interval
           FROM generate_series(1, 250) g`,
      );
      await ds.query(`INSERT INTO system_settings (key, value) VALUES ('dividendEditWindowDays', '300'::jsonb)`);
      await expect(
        slots.setSlots(ADMIN, { userId: U(1), slots: 1, quarter: '2026Q3', reason: 'x' }),
      ).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_QUARTER_LOCKED' } } });
    });

    it('transfer rules: same account, not enough slots, expiring source, unknown target', async () => {
      await user(1);
      await user(2);
      await slots.setSlots(ADMIN, { userId: U(1), slots: 2, reason: 'seed' });
      const t = (over: object) => slots.transfer(ADMIN, { fromUserId: U(1), toUserId: U(2), slots: 1, reason: 'x', ...over });
      await expect(t({ toUserId: U(1) })).rejects.toBeDefined();
      await expect(t({ slots: 3 })).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_SLOT_INSUFFICIENT' } } });
      await expect(t({ slots: 0 })).rejects.toBeDefined();
      await expect(t({ toUserId: U(404) })).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_USER_NOT_FOUND' } } });
      expect(await ds.query(`SELECT count(*)::int AS n FROM dividend_slot_entries WHERE kind <> 'SET'`)).toEqual([{ n: 0 }]);
    });

    it('expiring slots cannot be transferred, and slots cannot be moved into an expiring holding: nothing is written', async () => {
      for (const n of [1, 2, 3]) await user(n);
      const E = new Date('2027-06-01T00:00:00Z');
      await slots.setSlots(ADMIN, { userId: U(1), slots: 5, expiresAt: E, reason: 'expiring' });
      await slots.setSlots(ADMIN, { userId: U(2), slots: 2, reason: 'no expiry' });
      const t = (from: number, to: number, n: number) => slots.transfer(ADMIN, { fromUserId: U(from), toUserId: U(to), slots: n, reason: 'x' });
      const rows = async () => (await ds.query(`SELECT count(*)::int AS n FROM dividend_slot_entries`))[0].n;
      const before = await rows();
      const refused = (field: string) => ({ response: { error: { code: 'DIVIDEND_INPUT_INVALID', details: { field } } } });

      // from an expiring holding: to an empty account, to a non-expiring one, part or all of it
      await expect(t(1, 3, 1)).rejects.toMatchObject(refused('fromUserId'));
      await expect(t(1, 2, 5)).rejects.toMatchObject(refused('fromUserId'));
      // non-expiring slots into an expiring holding
      await expect(t(2, 1, 1)).rejects.toMatchObject(refused('toUserId'));
      expect(await rows()).toBe(before);

      // non-expiring to an empty account still works
      await t(2, 3, 2);
      expect((await slots.holdings('2026Q4')).totalSlots).toBe(7);

      // once an admin sets the same number again without an expiry, those slots can move
      await slots.setSlots(ADMIN, { userId: U(1), slots: 5, reason: 'drop the expiry' });
      await t(1, 3, 1);
      expect((await slots.holdings('2026Q4')).totalSlots).toBe(7);
    });

    it('concurrency: 8 parallel allocations against maxTotalSlots = 10 -> exactly 5 succeed, total never above the cap', async () => {
      for (let n = 1; n <= 8; n += 1) await user(n);
      caps = { maxTotalSlots: 10 };
      const results = await Promise.allSettled(
        Array.from({ length: 8 }, (_, i) => slots.setSlots(ADMIN, { userId: U(i + 1), slots: 2, reason: 'race' })),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(3);
      expect((await slots.holdings()).totalSlots).toBe(10);
    });

    it('concurrency: two parallel transfers of 3 out of 5 -> one wins, one is insufficient, slots are conserved', async () => {
      for (const n of [1, 2, 3]) await user(n);
      await slots.setSlots(ADMIN, { userId: U(1), slots: 5, reason: 'seed' });
      const results = await Promise.allSettled([
        slots.transfer(ADMIN, { fromUserId: U(1), toUserId: U(2), slots: 3, reason: 'a' }),
        slots.transfer(ADMIN, { fromUserId: U(1), toUserId: U(3), slots: 3, reason: 'b' }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect((await slots.holdings()).totalSlots).toBe(5);
    });
  });

  describe('report (R2e) on real data', () => {
    // a quarter in the far future relative to the real clock so rate rows may be dated inside it
    const Q = '2099Q2'; // 2099-04-01 .. 2099-06-30 Taipei
    const REPORT_NOW = new Date('2099-07-05T00:00:00Z');

    async function order(n: number, o: { total: string; shipping: string; status?: string; eligibleAt: string | null; orderedAt?: string; deliveredAt?: string }) {
      await ds.getRepository(Order).insert({
        regionCode: 'TW',
        id: U(1000 + n), code: `R${n}`, buyerId: U(1), shopId: U(2), status: o.status ?? 'DELIVERED',
        subtotal: o.total, shippingFee: o.shipping, total: o.total,
        paymentMethod: 'OFF_PLATFORM', shippingAddress: { fullName: 'a' },
        salesEligibleAt: o.eligibleAt ? new Date(o.eligibleAt) : null,
        createdAt: new Date(o.orderedAt ?? o.eligibleAt ?? '2099-05-01T04:00:00Z'),
        deliveredAt: o.deliveredAt ? new Date(o.deliveredAt) : null,
      } as never);
      return U(1000 + n);
    }
    async function rma(orderId: string, status: string, amount: string | null, changedAt?: string) {
      await ds.getRepository(RmaRequest).insert({
        orderId, buyerId: U(1), shopId: U(2), status, reason: 'r',
        ...(changedAt ? { statusChangedAt: new Date(changedAt) } : {}),
        bankInfo: { bankName: 'b', accountNumber: '1', accountName: 'a' },
        refundAmount: amount,
      } as never);
    }
    const slotRow = (userId: string, n: number, quarter = Q) =>
      ds.query(
        `INSERT INTO dividend_slot_entries (user_id, quarter, slots, kind, reason, created_by) VALUES ($1, $2, $3, 'SET', 'seed', $4)`,
        [userId, quarter, n, U(9)],
      );

    beforeEach(() => {
      report.now = () => REPORT_NOW;
      slots.now = () => REPORT_NOW;
    });

    it('doc example: 1,000,000 NTD x 10% = 100,000; 5 of 100 slots = 5,000; no writes to orders / rma_requests', async () => {
      await user(1);
      await user(2);
      await order(1, { total: '1000000.00', shipping: '0.00', eligibleAt: '2099-05-01T04:00:00Z' });
      await slotRow(U(1), 5);
      await slotRow(U(2), 95);
      const before = await ds.query(`SELECT md5(string_agg(o::text, '|' ORDER BY id)) AS h FROM orders o`);
      const r = await report.report(Q);
      expect(r.byRateInterval).toEqual([
        expect.objectContaining({ from: '2099-04-01', to: '2099-06-30', ratePercent: 10, isDefaultRate: true, salesBaseCents: 100_000_000, poolCents: 10_000_000 }),
      ]);
      expect(r.totals).toMatchObject({ totalSlots: 100, poolCents: 10_000_000, pool: '100000.00', distributedNtd: 100_000 });
      expect(r.byAccount.find((a) => a.userId === U(1))).toMatchObject({ slots: 5, shareNtd: 5_000, email: 'u1@example.com' });
      expect(r.remainder).toEqual({ label: REMAINDER_LABEL, cents: 0, amount: '0.00' });
      expect(r).toMatchObject({ closed: true, locked: true, rewardDateSource: 'orders.sales_eligible_at' });
      expect(await ds.query(`SELECT md5(string_agg(o::text, '|' ORDER BY id)) AS h FROM orders o`)).toEqual(before);
    });

    it('sales base = total - shipping - completed partial refunds; cancelled, refunded, pending-refund, other quarters and ineligible orders are out', async () => {
      await user(1);
      await slotRow(U(1), 1);
      await order(1, { total: '1000.00', shipping: '50.00', eligibleAt: '2099-04-10T00:00:00Z' }); // 950
      const o2 = await order(2, { total: '500.00', shipping: '5.00', eligibleAt: '2099-04-11T00:00:00Z' }); // 495 - 100.25 partial = 394.75
      await rma(o2, 'COMPLETED', '100.25');
      await rma(o2, 'CLOSED', '400.00'); // closed RMA refunded nothing
      await rma(o2, 'REFUND_PENDING', '50.00'); // not completed yet
      await order(3, { total: '700.00', shipping: '0.00', status: 'REFUNDED', eligibleAt: '2099-04-12T00:00:00Z' });
      await order(4, { total: '700.00', shipping: '0.00', status: 'CANCELLED', eligibleAt: '2099-04-12T00:00:00Z' });
      await order(5, { total: '700.00', shipping: '0.00', status: 'REFUND_APPROVED', eligibleAt: '2099-04-12T00:00:00Z' });
      await order(6, { total: '700.00', shipping: '0.00', eligibleAt: null }); // not sales-eligible yet
      await order(7, { total: '700.00', shipping: '0.00', eligibleAt: '2099-03-31T15:59:59.999Z' }); // 1 ms before the quarter (Taipei)
      await order(8, { total: '700.00', shipping: '0.00', eligibleAt: '2099-06-30T16:00:00.000Z' }); // first instant of Q3
      const o9 = await order(9, { total: '10.00', shipping: '8.00', eligibleAt: '2099-04-13T00:00:00Z' });
      await rma(o9, 'COMPLETED', '9.00'); // refund above total-shipping: clamped at 0, never negative
      const r = await report.report(Q);
      expect(r.totals.salesBaseCents).toBe(95_000 + 39_475);
      expect(r.totals.orderCount).toBe(3);
      expect(r.excluded.pendingRefundOrders).toBe(1);
    });

    describe('C1-8 tax excluded from the sales base (tax-inclusive prices)', () => {
      afterEach(() => {
        taxBps = 0;
        taxBpsAtLock = 0;
      });

      it('off (default): the base is exactly what it was, report says tax not applied', async () => {
        await user(1);
        await slotRow(U(1), 1);
        await order(1, { total: '1050.00', shipping: '0.00', eligibleAt: '2099-04-10T00:00:00Z' });
        const r = await report.report(Q);
        expect(r.totals).toMatchObject({ salesBaseCents: 105_000, salesBaseBeforeTaxCents: 105_000, taxExcludedCents: 0 });
        expect(r.tax).toEqual({ applied: false, rateBps: 0, ratePercent: 0 });
      });

      it('on at 5%: base = base / 1.05 cut to whole TWD per order, after shipping and partial refunds', async () => {
        taxBps = taxBpsAtLock = 500;
        await user(1);
        await slotRow(U(1), 1);
        await order(1, { total: '1050.00', shipping: '0.00', eligibleAt: '2099-04-10T00:00:00Z' }); // 1000.00 exactly
        const o2 = await order(2, { total: '100.00', shipping: '5.00', eligibleAt: '2099-04-10T00:00:00Z' }); // 95.00 - 0.03 refund = 94.97 -> 90.44 -> 90
        await rma(o2, 'COMPLETED', '0.03');
        await order(3, { total: '0.10', shipping: '0.00', eligibleAt: '2099-04-11T00:00:00Z' }); // under 1 TWD -> 0
        const r = await report.report(Q);
        const expected = excludeTaxCents(105_000, 500) + excludeTaxCents(9_497, 500) + excludeTaxCents(10, 500);
        expect(excludeTaxCents(105_000, 500)).toBe(100_000);
        expect(excludeTaxCents(9_497, 500)).toBe(9_000);
        expect(excludeTaxCents(10, 500)).toBe(0);
        expect(r.totals.salesBaseCents).toBe(expected);
        expect(r.totals.salesBaseBeforeTaxCents).toBe(105_000 + 9_497 + 10);
        expect(r.totals.taxExcludedCents).toBe(105_000 + 9_497 + 10 - expected);
        expect(r.tax).toEqual({ applied: true, rateBps: 500, ratePercent: 5 });
        // the pool follows the taxed base (default 10% rate)
        expect(r.byRateInterval[0].poolCents).toBe(Math.floor((expected * 1000) / 10_000));
      });

      it('a LOCKED quarter keeps the tax it had at its lock instant: toggling tax later does not rewrite it', async () => {
        await user(1);
        await slotRow(U(1), 1);
        await order(1, { total: '1050.00', shipping: '0.00', eligibleAt: '2099-04-10T00:00:00Z' });
        taxBps = 500; // switched on AFTER the quarter locked ...
        taxBpsAtLock = 0; // ... the history says it was off at the lock instant
        const locked = await report.report(Q);
        expect(locked.locked).toBe(true);
        expect(locked.totals.salesBaseCents).toBe(105_000);
        expect(locked.tax.applied).toBe(false);
        // an open (not yet locked) quarter follows the live setting
        report.now = () => new Date('2099-05-05T00:00:00Z');
        const open = await report.report(Q);
        expect(open.locked).toBe(false);
        expect(open.totals.salesBaseCents).toBe(100_000);
        expect(open.tax.applied).toBe(true);
      });

      it('SQL and the pure function agree on awkward rates and amounts (no float drift)', async () => {
        await user(1);
        await slotRow(U(1), 1);
        const amounts = ['0.01', '0.99', '12.34', '99999.99', '1234567.89'];
        for (const [i, bps] of [525, 1, 9999, 10_000, 333].entries()) {
          await ds.query('DELETE FROM rma_requests');
          await ds.query('DELETE FROM orders');
          taxBps = taxBpsAtLock = bps;
          for (const [j, a] of amounts.entries()) {
            await order(100 + j, { total: a, shipping: '0.00', eligibleAt: '2099-04-10T00:00:00Z' });
          }
          const r = await report.report(Q);
          const want = amounts.reduce((acc, a) => acc + excludeTaxCents(Math.round(Number(a) * 100), bps), 0);
          expect({ i, bps, got: r.totals.salesBaseCents }).toEqual({ i, bps, got: want });
        }
      });
    });

    it('a LOCKED quarter is stable: refunds completed after the lock are shown apart and not applied; an unlocked one counts them', async () => {
      await user(1);
      await slotRow(U(1), 1);
      const o = await order(1, { total: '1000.00', shipping: '0.00', eligibleAt: '2099-05-01T04:00:00Z' });
      await rma(o, 'COMPLETED', '100.00', '2099-06-10T00:00:00Z'); // before the lock
      // XX = 0: Q2 2099 locks at 2099-06-30T16:01:00Z
      await rma(o, 'COMPLETED', '400.00', '2099-06-30T16:01:00.001Z'); // after the lock
      let r = await report.report(Q);
      expect(r.locked).toBe(true);
      expect(r.totals.salesBaseCents).toBe(90_000); // only the 100.00 completed before the lock
      expect(r.totals.poolCents).toBe(9_000);
      expect(r.refundsAfterLock).toEqual({ refundCents: 40_000, refund: '400.00', orderCount: 1, appliedToPool: false });
      // the instant itself still counts as before the lock
      await ds.query(`DELETE FROM rma_requests`);
      await rma(o, 'COMPLETED', '400.00', '2099-06-30T16:01:00.000Z');
      r = await report.report(Q);
      expect(r.totals.salesBaseCents).toBe(60_000);
      expect(r.refundsAfterLock.refundCents).toBe(0);
      // unlocked: everything counts, nothing is "after the lock"
      await ds.query(`DELETE FROM rma_requests`);
      await rma(o, 'COMPLETED', '100.00', '2099-06-10T00:00:00Z');
      await rma(o, 'COMPLETED', '400.00', '2099-06-30T16:01:00.001Z');
      report.now = () => new Date('2099-06-20T00:00:00Z');
      r = await report.report(Q);
      expect(r.locked).toBe(false);
      expect(r.totals.salesBaseCents).toBe(50_000);
      expect(r.refundsAfterLock).toMatchObject({ refundCents: 0, orderCount: 0 });
    });

    it('rate change inside the quarter: orders before the effective date use 10%, from it 12% (order date in Taipei)', async () => {
      await user(1);
      await slotRow(U(1), 1);
      await rates.create(ADMIN, { ratePercent: 12, effectiveDate: '2099-05-15', reason: 'client' });
      await order(1, { total: '600000.00', shipping: '0.00', eligibleAt: '2099-05-14T15:59:59.999Z' }); // 14 May 23:59:59.999 Taipei
      await order(2, { total: '400000.00', shipping: '0.00', eligibleAt: '2099-05-14T16:00:00.000Z' }); // 15 May 00:00 Taipei
      const r = await report.report(Q);
      expect(r.byRateInterval.map((i) => [i.from, i.to, i.ratePercent, i.salesBaseCents, i.poolCents])).toEqual([
        ['2099-04-01', '2099-05-14', 10, 60_000_000, 6_000_000],
        ['2099-05-15', '2099-06-30', 12, 40_000_000, 4_800_000],
      ]);
      expect(r.totals.poolCents).toBe(10_800_000);
      expect(r.byAccount[0].shareNtd).toBe(108_000);
    });

    it('sheet #6 example: the rate follows the order date, also across quarters and for a manual order entered late', async () => {
      await user(1);
      await slotRow(U(1), 1);
      await rates.create(ADMIN, { ratePercent: 12, effectiveDate: '2099-05-15', reason: 'client' });
      const o = (n: number, total: string, orderedAt: string, eligibleAt: string, deliveredAt?: string) =>
        order(n, { total, shipping: '0.00', orderedAt, eligibleAt, deliveredAt });
      // placed 10/05 (10%) and only eligible 20/05, after the new rate
      await o(1, '1000.00', '2099-05-10T04:00:00Z', '2099-05-20T04:00:00Z');
      // placed 20/05: 12%
      await o(2, '2000.00', '2099-05-20T04:00:00Z', '2099-05-30T04:00:00Z');
      // placed in the previous quarter, rewarded in this one
      await o(3, '4000.00', '2099-03-28T04:00:00Z', '2099-04-05T04:00:00Z');
      // manual order: entered 20/05, delivered 10/05 -> the earlier day, 10%
      await o(4, '8000.00', '2099-05-20T04:00:00Z', '2099-05-21T04:00:00Z', '2099-05-10T04:00:00Z');
      const r = await report.report(Q);
      expect(r.byRateInterval.map((i) => [i.from, i.to, i.ratePercent, i.salesBaseCents])).toEqual([
        ['2099-03-28', '2099-05-14', 10, 1_300_000],
        ['2099-05-15', '2099-06-30', 12, 200_000],
      ]);
      expect(r.totals.poolCents).toBe(154_000);
    });

    it('no slots -> fund 0; floor + remainder as its own line; slots 1 -> 3 uses 3; expired slots do not count', async () => {
      await user(1);
      await user(2);
      await user(3);
      await order(1, { total: '1000000.00', shipping: '0.00', eligibleAt: '2099-05-01T04:00:00Z' });
      let r = await report.report(Q);
      expect(r.totals).toMatchObject({ poolCents: 0, rawPoolCents: 10_000_000, totalSlots: 0 });
      expect(r.byAccount).toEqual([]);
      expect(r.remainder.cents).toBe(0);

      await slotRow(U(1), 1);
      await slotRow(U(1), 3); // 1 at the start, 3 at the end
      await slotRow(U(2), 1);
      await slotRow(U(3), 1);
      r = await report.report(Q);
      expect(r.byAccount.map((a) => [a.userId, a.slots]).sort()).toEqual([[U(1), 3], [U(2), 1], [U(3), 1]].sort());
      // pool 100,000 NTD / 5 slots: 20,000 each unit -> U1 60,000, others 20,000; nothing left
      expect(r.totals.totalSlots).toBe(5);
      expect(r.byAccount.find((a) => a.userId === U(1))?.shareNtd).toBe(60_000);
      expect(r.remainder.cents).toBe(0);

      await slotRow(U(3), 2); // U3 goes 1 -> 2
      r = await report.report(Q); // U1 3, U2 1, U3 2 = 6 slots: 100000/6 = 16666.66..
      expect(r.byAccount.map((a) => [a.slots, a.shareNtd]).sort()).toEqual([[1, 16_666], [2, 33_333], [3, 50_000]]);
      expect(r.remainder).toEqual({ label: REMAINDER_LABEL, cents: 100, amount: '1.00' }); // 100000.00 - 99999
      const distributed = r.byAccount.reduce((a, s) => a + s.shareNtd * 100, 0);
      expect(distributed + r.remainder.cents).toBe(r.totals.poolCents);
    });

    it('runs inside a READ ONLY transaction: no write statement is issued, and Postgres would refuse one', async () => {
      await user(1);
      await slotRow(U(1), 1);
      const seen: string[] = [];
      const real = ds.transaction.bind(ds);
      const spy = jest.spyOn(ds, 'transaction').mockImplementation(((...args: unknown[]) => {
        const fn = args[args.length - 1] as (m: { query: (q: string, p?: unknown[]) => Promise<unknown> }) => Promise<unknown>;
        const wrapped = (m: { query: (q: string, p?: unknown[]) => Promise<unknown> }) => {
          const q = m.query.bind(m);
          m.query = (sql: string, p?: unknown[]) => {
            seen.push(sql);
            return q(sql, p);
          };
          return fn(m);
        };
        return (real as (...a: unknown[]) => Promise<unknown>)(...args.slice(0, -1), wrapped);
      }) as never);
      try {
        await report.report(Q);
      } finally {
        spy.mockRestore();
      }
      expect(seen[0]).toBe('SET TRANSACTION READ ONLY');
      expect(seen.filter((s) => /^\s*(INSERT|UPDATE|DELETE|TRUNCATE|CREATE|ALTER|DROP)/i.test(s))).toEqual([]);
      let refused = '';
      await ds
        .transaction('REPEATABLE READ', async (m) => {
          await m.query('SET TRANSACTION READ ONLY');
          await m.query(`INSERT INTO dividend_rates (rate_bps, effective_date, reason) VALUES (1, '2099-01-01', 'x')`);
        })
        .catch((e: Error) => {
          refused = e.message;
        });
      expect(refused).toMatch(/read-only transaction/);
    });

    it('invalid quarter keys are rejected', async () => {
      await expect(report.report('2026-Q4')).rejects.toMatchObject({ response: { error: { code: 'DIVIDEND_INPUT_INVALID' } } });
      await expect(report.report("2026Q4'; DROP TABLE orders;--")).rejects.toBeDefined();
    });
  });
});
