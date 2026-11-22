import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { SystemSettings1724700000000 } from '../../database/migrations/1724700000000-SystemSettings';
import { SystemSettingHistory } from './entities/system-setting-history.entity';
import { SystemSetting } from './entities/system-setting.entity';
import { SettingsService } from './settings.service';

/** Real-Postgres check of the migration, the advisory-locked write and the append-only trigger. */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('settings store on real Postgres (R2a)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  const audit = { info: jest.fn() };
  const actor = { id: '00000000-0000-4000-8000-000000000001' } as never;

  beforeAll(async () => {
    ds = await openScratchDb('t_settings', { entities: [SystemSetting, SystemSettingHistory] });
    const qr = ds.createQueryRunner();
    const migration = new SystemSettings1724700000000();
    await migration.up(qr);
    await migration.up(qr); // idempotent
    await qr.release();
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_settings');
  });
  beforeEach(async () => {
    audit.info.mockReset();
    await ds.query('TRUNCATE system_settings');
  });

  it('stores, reads back, and writes a history row with old/new/reason/actor', async () => {
    const svc = new SettingsService(ds, audit as never);
    await expect(svc.get('dividendEditWindowDays')).resolves.toBeNull();
    await svc.set(actor, 'dividendEditWindowDays', 15, 'client said 15');
    await svc.set(actor, 'dividendEditWindowDays', null, 'reset');
    const fresh = new SettingsService(ds, audit as never); // no shared cache
    await expect(fresh.get('dividendEditWindowDays')).resolves.toBeNull();
    const hist = await fresh.history('dividendEditWindowDays');
    expect(hist.map((h) => [h.oldValue, h.newValue, h.reason, h.changedBy])).toEqual([
      [15, null, 'reset', '00000000-0000-4000-8000-000000000001'],
      [null, 15, 'client said 15', '00000000-0000-4000-8000-000000000001'],
    ]);
    const rows = await ds.query('SELECT key, value FROM system_settings');
    expect(rows).toEqual([{ key: 'dividendEditWindowDays', value: null }]);
  });

  it('two concurrent first writes of one key both succeed and leave one row and two history rows', async () => {
    const a = new SettingsService(ds, audit as never);
    const b = new SettingsService(ds, audit as never);
    await Promise.all([
      a.set(actor, 'maxTotalSlots', 10, 'a'),
      b.set(actor, 'maxTotalSlots', 20, 'b'),
    ]);
    const rows = await ds.query('SELECT value FROM system_settings WHERE key = $1', ['maxTotalSlots']);
    expect(rows).toHaveLength(1);
    const hist = await ds.query('SELECT old_value, new_value FROM system_settings_history WHERE key = $1', ['maxTotalSlots']);
    expect(hist).toHaveLength(2);
    // the chain is consistent: the second writer saw the first writer's value
    const second = hist.find((h: { old_value: number | null }) => h.old_value !== null);
    const first = hist.find((h: { old_value: number | null }) => h.old_value === null);
    expect(second.old_value).toBe(first.new_value);
    expect(rows[0].value).toBe(second.new_value);
  });

  it('history is append-only: UPDATE and DELETE are rejected by the trigger', async () => {
    const svc = new SettingsService(ds, audit as never);
    await svc.set(actor, 'maxSlotsPerAccount', 3, 'cap');
    await expect(ds.query(`UPDATE system_settings_history SET reason = 'x'`)).rejects.toThrow(/append-only/);
    await expect(ds.query(`DELETE FROM system_settings_history`)).rejects.toThrow(/append-only/);
  });

  it('down drops the objects and can be re-applied', async () => {
    const qr = ds.createQueryRunner();
    const migration = new SystemSettings1724700000000();
    await migration.down(qr);
    await expect(ds.query('SELECT 1 FROM system_settings')).rejects.toThrow();
    await migration.up(qr);
    await ds.query('SELECT 1 FROM system_settings_history');
    await qr.release();
  });

  it('C1-8 getAsOf: the value in force at an instant, from the append-only history (default before the first change)', async () => {
    const svc = new SettingsService(ds, audit as never);
    await svc.set(actor, 'taxEnabled', true, 'on');
    await svc.set(actor, 'taxRatePercent', 5, 'five');
    await svc.set(actor, 'taxEnabled', false, 'off again');
    // fix the history instants so the test does not depend on the wall clock
    await ds.query(`ALTER TABLE system_settings_history DISABLE TRIGGER USER`);
    await ds.query(`UPDATE system_settings_history SET at = '2099-01-10T00:00:00Z' WHERE key = 'taxEnabled' AND new_value = 'true'::jsonb`);
    await ds.query(`UPDATE system_settings_history SET at = '2099-01-20T00:00:00Z' WHERE key = 'taxEnabled' AND new_value = 'false'::jsonb`);
    await ds.query(`UPDATE system_settings_history SET at = '2099-01-12T00:00:00Z' WHERE key = 'taxRatePercent'`);
    await ds.query(`ALTER TABLE system_settings_history ENABLE TRIGGER USER`);
    const fresh = new SettingsService(ds, audit as never);
    const at = (d: string) => new Date(`${d}T00:00:00Z`);
    await expect(fresh.getAsOf('taxEnabled', at('2099-01-01'))).resolves.toBe(false); // default before the first change
    await expect(fresh.getAsOf('taxEnabled', at('2099-01-10'))).resolves.toBe(true);
    await expect(fresh.getAsOf('taxEnabled', at('2099-01-19'))).resolves.toBe(true);
    await expect(fresh.getAsOf('taxEnabled', at('2099-01-20'))).resolves.toBe(false);
    await expect(fresh.getAsOf('taxRatePercent', at('2099-01-11'))).resolves.toBe(0);
    await expect(fresh.getAsOf('taxRatePercent', at('2099-02-01'))).resolves.toBe(5);
    await expect(fresh.getAsOf('proofStaleAutoCancelDays', at('2099-02-01'))).resolves.toBeNull(); // never changed: current value
    // tax on at the lock instant, switched off afterwards: the locked quarter still sees 5%
    await expect(fresh.getDividendTaxRateBps(at('2099-01-15'))).resolves.toBe(500);
    await expect(fresh.getDividendTaxRateBps()).resolves.toBe(0);
  });

  it('N3: with concurrent writers of one key the history replay equals the stored value (commit order = at order)', async () => {
    for (let round = 0; round < 25; round++) {
      await ds.query('TRUNCATE system_settings');
      const writers = [1, 2, 3].map(() => new SettingsService(ds, audit as never));
      const values = [round * 3 + 1, round * 3 + 2, round * 3 + 3];
      await Promise.all(writers.map((w, i) => w.set(actor, 'maxSlotsPerAccount', values[i], `w${i}`)));
      const stored = (await ds.query(`SELECT value FROM system_settings WHERE key = 'maxSlotsPerAccount'`))[0].value;
      const replay = await new SettingsService(ds, audit as never).getAsOf('maxSlotsPerAccount', new Date('2999-01-01T00:00:00Z'));
      expect({ round, replay }).toEqual({ round, replay: stored });
    }
  });
});
